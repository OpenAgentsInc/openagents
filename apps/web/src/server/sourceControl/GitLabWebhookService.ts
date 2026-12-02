import { timingSafeEqual } from "node:crypto"
import { Effect } from "effect"
import {
  DEFAULT_MAX_FIX_ITERATIONS_PER_PR,
  evaluateFixIterationBudget
} from "@openagentsinc/shared/autonomous-policy.ts"
import { parseGitLabRepoSlug } from "@openagentsinc/shared/source-control.ts"
import type {
  PatchPullRequestRequest,
  PullRequestStatus
} from "@openagentsinc/shared/teams-projects.ts"
import {
  GitHubWebhookStateStore,
  type GitHubWebhookAction,
  type GitHubWebhookDeps,
  type GitHubWebhookProcessResult,
  type ProcessGitHubWebhookOptions
} from "../GitHubWebhookService.ts"

export interface VerifyGitLabWebhookTokenOptions {
  readonly tokenHeader: string | null | undefined
  readonly secret: string
}

/**
 * Constant-time verification of GitLab's `X-Gitlab-Token` webhook secret header.
 */
export const verifyGitLabWebhookToken = (opts: VerifyGitLabWebhookTokenOptions): boolean => {
  const secret = opts.secret.trim()
  const provided = typeof opts.tokenHeader === "string" ? opts.tokenHeader.trim() : ""
  if (secret.length === 0 || provided.length === 0) return false
  const a = Buffer.from(provided, "utf8")
  const b = Buffer.from(secret, "utf8")
  return a.length === b.length && timingSafeEqual(a, b)
}

export type ParsedGitLabWebhookEvent =
  | {
      readonly kind: "merge_request"
      readonly repoSlug: string
      readonly mrNumber: number
      readonly branchName: string
      readonly action: string
      readonly title: string
      readonly url: string
      readonly status: PullRequestStatus
      readonly merged: boolean
      readonly draft: boolean
    }
  | {
      readonly kind: "pipeline"
      readonly repoSlug: string
      readonly branchName: string
      readonly headSha: string
      readonly mrNumber: number | null
      readonly status: string
      readonly failedJobs: ReadonlyArray<string>
      readonly pipelineUrl: string | null
    }
  | {
      readonly kind: "note"
      readonly repoSlug: string
      readonly mrNumber: number
      readonly branchName: string
      readonly reviewerLogin: string
      readonly body: string
      readonly url: string | null
      readonly isBot: boolean
    }
  | {
      readonly kind: "ignored"
      readonly eventName: string
      readonly reason: string
    }

const asRecord = (val: unknown): Record<string, unknown> | null =>
  typeof val === "object" && val !== null && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : null

const extractProjectSlug = (payload: Record<string, unknown>): string | null => {
  const project = asRecord(payload["project"])
  const pathWithNs =
    typeof project?.["path_with_namespace"] === "string"
      ? project["path_with_namespace"]
      : typeof project?.["web_url"] === "string"
        ? project["web_url"]
        : ""
  const parsed = parseGitLabRepoSlug(pathWithNs)
  return parsed ? parsed.projectPath : null
}

/**
 * Parses a GitLab webhook JSON payload (`Merge Request Hook`, `Pipeline Hook`, `Note Hook`)
 * into a typed internal event.
 */
export const parseGitLabWebhookEvent = (
  eventHeader: string,
  rawPayload: unknown
): ParsedGitLabWebhookEvent => {
  const payload = asRecord(rawPayload)
  if (!payload) {
    return { kind: "ignored", eventName: eventHeader, reason: "non_object_payload" }
  }
  const objectKind =
    typeof payload["object_kind"] === "string"
      ? payload["object_kind"].trim().toLowerCase()
      : eventHeader.trim().toLowerCase()
  const repoSlug = extractProjectSlug(payload)
  if (!repoSlug) {
    return { kind: "ignored", eventName: objectKind, reason: "missing_project_slug" }
  }

  if (objectKind === "merge_request" || eventHeader === "Merge Request Hook") {
    const attrs = asRecord(payload["object_attributes"])
    const iid = typeof attrs?.["iid"] === "number" ? attrs["iid"] : 0
    if (!Number.isSafeInteger(iid) || iid < 1) {
      return { kind: "ignored", eventName: objectKind, reason: "missing_mr_iid" }
    }
    const action = typeof attrs?.["action"] === "string" ? attrs["action"].toLowerCase() : "update"
    const state = typeof attrs?.["state"] === "string" ? attrs["state"].toLowerCase() : "opened"
    const draft = attrs?.["draft"] === true || attrs?.["work_in_progress"] === true
    const merged = state === "merged" || action === "merge"
    const status: PullRequestStatus = merged
      ? "merged"
      : state === "closed"
        ? "closed"
        : action === "approved"
          ? "approved"
          : draft
            ? "draft"
            : "open"
    return {
      kind: "merge_request",
      repoSlug,
      mrNumber: iid,
      branchName: typeof attrs?.["source_branch"] === "string" ? attrs["source_branch"] : "",
      action,
      title: typeof attrs?.["title"] === "string" ? attrs["title"] : `MR !${iid}`,
      url: typeof attrs?.["url"] === "string" ? attrs["url"] : "",
      status,
      merged,
      draft
    }
  }

  if (objectKind === "pipeline" || eventHeader === "Pipeline Hook") {
    const attrs = asRecord(payload["object_attributes"])
    const mr = asRecord(payload["merge_request"])
    const builds = Array.isArray(payload["builds"])
      ? (payload["builds"] as ReadonlyArray<Record<string, unknown>>)
      : []
    const failedJobs = builds
      .filter((b) => b["status"] === "failed" && b["allow_failure"] !== true)
      .map((b) => (typeof b["name"] === "string" ? b["name"] : "job"))
    return {
      kind: "pipeline",
      repoSlug,
      branchName:
        typeof mr?.["source_branch"] === "string"
          ? mr["source_branch"]
          : typeof attrs?.["ref"] === "string"
            ? attrs["ref"]
            : "",
      headSha: typeof attrs?.["sha"] === "string" ? attrs["sha"] : "",
      mrNumber: typeof mr?.["iid"] === "number" ? mr["iid"] : null,
      status: typeof attrs?.["status"] === "string" ? attrs["status"].toLowerCase() : "",
      failedJobs,
      pipelineUrl: typeof attrs?.["url"] === "string" ? attrs["url"] : null
    }
  }

  if (objectKind === "note" || eventHeader === "Note Hook") {
    const attrs = asRecord(payload["object_attributes"])
    const mr = asRecord(payload["merge_request"])
    const user = asRecord(payload["user"])
    if (attrs?.["noteable_type"] !== "MergeRequest" || !mr) {
      return { kind: "ignored", eventName: objectKind, reason: "non_mr_note" }
    }
    const iid = typeof mr["iid"] === "number" ? mr["iid"] : 0
    if (iid < 1) {
      return { kind: "ignored", eventName: objectKind, reason: "missing_mr_iid" }
    }
    const login =
      typeof user?.["username"] === "string"
        ? user["username"]
        : typeof user?.["name"] === "string"
          ? user["name"]
          : "reviewer"
    return {
      kind: "note",
      repoSlug,
      mrNumber: iid,
      branchName: typeof mr["source_branch"] === "string" ? mr["source_branch"] : "",
      reviewerLogin: login,
      body: typeof attrs["note"] === "string" ? attrs["note"] : "",
      url: typeof attrs["url"] === "string" ? attrs["url"] : null,
      isBot: user?.["bot"] === true || login.endsWith("_bot")
    }
  }

  return { kind: "ignored", eventName: objectKind || eventHeader, reason: "unsupported_event" }
}

/**
 * Processes a verified GitLab webhook event with delivery deduplication, PR status updates,
 * CI pipeline auto-fix dispatch with circuit breaker, review note dispatch, and auto-merge.
 */
export const processGitLabWebhookEvent = (
  event: ParsedGitLabWebhookEvent,
  deps: GitHubWebhookDeps,
  options?: ProcessGitHubWebhookOptions
): Effect.Effect<GitHubWebhookProcessResult> =>
  Effect.gen(function*() {
    const deliveryId = options?.deliveryId?.trim() || null
    const stateStore = options?.stateStore ?? deps.stateStore ?? GitHubWebhookStateStore.makeMemory()
    const actions: Array<GitHubWebhookAction> = []

    if (deliveryId !== null) {
      const claim = yield* stateStore
        .claimDelivery(`gitlab:${deliveryId}`, { eventName: event.kind })
        .pipe(Effect.orElseSucceed(() => ({ claimed: true, duplicate: false, deliveryId, receivedMs: Date.now(), expiresAtMs: Date.now() + 60_000 })))
      if (claim.duplicate) {
        return {
          ok: true,
          duplicate: true,
          deliveryId,
          eventKind: "ignored",
          matchedPrCount: 0,
          actions: [{ kind: "duplicate_delivery", deliveryId }]
        }
      }
    }

    if (event.kind === "ignored") {
      return {
        ok: true,
        duplicate: false,
        deliveryId,
        eventKind: "ignored",
        matchedPrCount: 0,
        actions: [{ kind: "ignored", eventName: event.eventName, reason: event.reason }]
      }
    }

    const matches = yield* deps.findTrackedPullRequests({
      repoSlug: event.repoSlug,
      ...(event.kind === "pipeline"
        ? event.mrNumber !== null
          ? { prNumber: event.mrNumber }
          : { branchName: event.branchName }
        : { prNumber: event.mrNumber })
    })

    if (matches.length === 0) {
      return {
        ok: true,
        duplicate: false,
        deliveryId,
        eventKind: "pull_request_lifecycle",
        matchedPrCount: 0,
        actions: [
          {
            kind: "no_matching_pr",
            repoSlug: event.repoSlug,
            prNumber: event.kind === "pipeline" ? event.mrNumber : event.mrNumber,
            branchName: event.branchName || null
          }
        ]
      }
    }

    for (const match of matches) {
      const { pr, ownerAccountId } = match

      if (event.kind === "merge_request") {
        const patch: PatchPullRequestRequest = {
          status: event.status,
          title: event.title
        }
        yield* deps.updatePullRequest(ownerAccountId, pr.projectId, pr.id, patch)
        actions.push({
          kind: "pr_updated",
          projectId: pr.projectId,
          prId: pr.id,
          prNumber: pr.prNumber,
          patch
        })

        if (event.merged && deps.onCoordinatorRollup) {
          const summary = `Merged GitLab MR !${pr.prNumber} (${pr.repoSlug}): ${event.title}`
          yield* deps.onCoordinatorRollup({
            accountId: ownerAccountId,
            projectId: pr.projectId,
            kind: "pr_merged",
            summary,
            conversationId: pr.conversationId,
            prNumber: pr.prNumber,
            repoSlug: pr.repoSlug
          })
          actions.push({
            kind: "coordinator_rollup",
            projectId: pr.projectId,
            prNumber: pr.prNumber,
            conversationId: pr.conversationId,
            rollupKind: "pr_merged",
            summary
          })
        }

        if (
          event.status === "approved" &&
          pr.autoMerge &&
          pr.ciFailed === 0 &&
          pr.ciInProgress === 0
        ) {
          const merged = yield* deps.tryAutoMergePr({
            accountId: ownerAccountId,
            projectId: pr.projectId,
            pr
          })
          actions.push({
            kind: "auto_merge_attempted",
            projectId: pr.projectId,
            prId: pr.id,
            prNumber: pr.prNumber,
            merged: merged.merged,
            error: merged.error ?? null
          })
        }
      } else if (event.kind === "pipeline") {
        const isSuccess = event.status === "success"
        const isFailed = event.status === "failed"
        const isRunning = event.status === "running" || event.status === "pending"
        const patch: PatchPullRequestRequest = {
          ciPassed: isSuccess ? Math.max(1, pr.ciPassed) : pr.ciPassed,
          ciInProgress: isRunning ? 1 : 0,
          ciFailed: isFailed ? Math.max(1, event.failedJobs.length) : 0
        }
        yield* deps.updatePullRequest(ownerAccountId, pr.projectId, pr.id, patch)
        actions.push({
          kind: "pr_updated",
          projectId: pr.projectId,
          prId: pr.id,
          prNumber: pr.prNumber,
          patch
        })

        if (isSuccess) {
          yield* stateStore.resetPrFixIteration(pr.repoSlug, pr.prNumber).pipe(Effect.ignore)
          if (pr.autoMerge && pr.status === "approved") {
            const merged = yield* deps.tryAutoMergePr({
              accountId: ownerAccountId,
              projectId: pr.projectId,
              pr
            })
            actions.push({
              kind: "auto_merge_attempted",
              projectId: pr.projectId,
              prId: pr.id,
              prNumber: pr.prNumber,
              merged: merged.merged,
              error: merged.error ?? null
            })
          }
        } else if (isFailed && pr.autoFixCi && (pr.status === "open" || pr.status === "draft")) {
          const maxIterations =
            (deps.resolveMaxFixIterationsPerPr
              ? yield* deps.resolveMaxFixIterationsPerPr({
                  accountId: ownerAccountId,
                  projectId: pr.projectId,
                  pr
                })
              : undefined) ??
            options?.maxFixIterationsPerPr ??
            deps.maxFixIterationsPerPr ??
            DEFAULT_MAX_FIX_ITERATIONS_PER_PR
          const inc = yield* stateStore
            .tryIncrementPrFixIteration({
              repoSlug: pr.repoSlug,
              prNumber: pr.prNumber,
              maxIterations,
              projectId: pr.projectId,
              reason: "gitlab_pipeline_failed"
            })
            .pipe(
              Effect.orElseSucceed(() => {
                const budget = evaluateFixIterationBudget({
                  currentIterations: 0,
                  maxFixIterationsPerPr: maxIterations
                })
                return {
                  allowed: budget.allowed,
                  currentIterations: 0,
                  nextIteration: budget.nextIteration,
                  limit: budget.limit
                }
              })
            )

          if (!inc.allowed) {
            const blockedQuestion = `GitLab CI pipeline still failing on MR !${pr.prNumber} after ${inc.limit} automated fix attempt(s). How should we proceed?`
            if (deps.updateThreadState) {
              yield* deps.updateThreadState({
                accountId: ownerAccountId,
                projectId: pr.projectId,
                conversationId: pr.conversationId,
                triageState: "waiting_on_user",
                triageSummary: `Circuit breaker reached on MR !${pr.prNumber}`,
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
              attempts: inc.currentIterations,
              limit: inc.limit,
              reason: "gitlab_pipeline_failed",
              triageState: "waiting_on_user",
              blockedQuestion
            })
          } else {
            const failedList =
              event.failedJobs.length > 0
                ? event.failedJobs.map((j) => `- ${j}`).join("\n")
                : `- Pipeline failed on ${event.headSha || pr.branchName}`
            const prompt = [
              `GitLab CI pipeline failed on MR !${pr.prNumber} (${pr.repoSlug}, branch \`${pr.branchName}\`): ${event.pipelineUrl ?? pr.url}`,
              failedList,
              `Investigate the failing job(s), fix the root cause on branch \`${pr.branchName}\`, and push.`
            ].join("\n")
            yield* deps.dispatchThreadTurn({
              accountId: ownerAccountId,
              projectId: pr.projectId,
              conversationId: pr.conversationId,
              prompt,
              reason: "gitlab_pipeline_failed"
            })
            actions.push({
              kind: "turn_dispatched",
              projectId: pr.projectId,
              prId: pr.id,
              prNumber: pr.prNumber,
              conversationId: pr.conversationId,
              reason: "gitlab_pipeline_failed"
            })
          }
        }
      } else if (event.kind === "note" && !event.isBot && event.body.trim().length > 0) {
        const prompt = [
          `New review comment from @${event.reviewerLogin} on GitLab MR !${pr.prNumber} (${pr.repoSlug}):`,
          event.body.slice(0, 2000),
          `Address this review comment on branch \`${pr.branchName}\` and push updates.`
        ].join("\n\n")
        yield* deps.dispatchThreadTurn({
          accountId: ownerAccountId,
          projectId: pr.projectId,
          conversationId: pr.conversationId,
          prompt,
          reason: "gitlab_review_note"
        })
        actions.push({
          kind: "turn_dispatched",
          projectId: pr.projectId,
          prId: pr.id,
          prNumber: pr.prNumber,
          conversationId: pr.conversationId,
          reason: "gitlab_review_note"
        })
      }
    }

    return {
      ok: true,
      duplicate: false,
      deliveryId,
      eventKind:
        event.kind === "merge_request"
          ? "pull_request_lifecycle"
          : event.kind === "pipeline"
            ? "check_suite_completed"
            : "pull_request_review_comment",
      matchedPrCount: matches.length,
      actions
    }
  })
