import { Context, Effect, Layer } from "effect"
import {
  detectSourceControlProvider,
  type InlineReviewCommentInput,
  type PullRequestDetail,
  type PullRequestDiffFile,
  type PullRequestMergeMethod,
  type PullRequestReviewVerdict,
  type SourceControlProviderKind
} from "@openagentsinc/shared/source-control.ts"
import type { ProjectPullRequest, PullRequestStatus } from "@openagentsinc/shared/teams-projects.ts"
import type {
  CheckPullRequestPathPolicyInput,
  CreateGitHubPrInput,
  FailedCheckSummary,
  GitHubCommitStatusState,
  GitHubPrErrorCode,
  ListPullRequestFilesInput,
  MergeGitHubPrResult,
  PrAutomationDirective,
  PublishedCommitStatus,
  PublishCommitStatusInput,
  PullRequestPathPolicyReport,
  ResolveGitHubTokenContext,
  SyncGitHubPrInput
} from "../GitHubPrService.ts"

export type SourceControlErrorCode = GitHubPrErrorCode

const defaultStatusForErrorCode = (code: SourceControlErrorCode): number => {
  switch (code) {
    case "no_token":
      return 401
    case "not_found":
      return 404
    case "conflict":
      return 409
    case "forbidden":
      return 403
    case "rate_limited":
      return 429
    case "validation":
      return 422
    case "api_error":
      return 502
  }
}

export class SourceControlError {
  readonly _tag = "SourceControlError" as const
  readonly provider: SourceControlProviderKind
  readonly code: SourceControlErrorCode
  readonly status: number
  readonly message: string

  constructor(
    provider: SourceControlProviderKind,
    code: SourceControlErrorCode,
    message: string,
    status?: number
  ) {
    this.provider = provider
    this.code = code
    this.message = message
    this.status = status ?? defaultStatusForErrorCode(code)
  }
}

export interface SyncedPullRequest {
  readonly provider: SourceControlProviderKind
  readonly host: string
  readonly repoSlug: string
  readonly prNumber: number
  readonly title: string
  readonly url: string
  readonly branchName: string
  readonly baseBranch: string
  readonly headSha: string
  readonly status: PullRequestStatus
  readonly mergeable: boolean | null
  readonly mergeableState: string | null
  readonly additions: number
  readonly deletions: number
  readonly ciPassed: number
  readonly ciInProgress: number
  readonly ciFailed: number
  readonly failedChecks: ReadonlyArray<FailedCheckSummary>
  readonly approvedByLogins: ReadonlyArray<string>
  readonly changesRequestedByLogins: ReadonlyArray<string>
}

export interface CreatePullRequestInput extends CreateGitHubPrInput {}
export interface SyncPullRequestInput extends SyncGitHubPrInput {}

export interface ListPullRequestsInput {
  readonly repoSlug: string
  readonly state?: "open" | "closed" | "merged" | "all" | undefined
  readonly limit?: number | undefined
}

export interface GetPullRequestDetailInput {
  readonly repoSlug: string
  readonly prNumber: number
}

export interface PullRequestDiffBundle {
  readonly files: ReadonlyArray<PullRequestDiffFile>
  readonly unifiedPatch: string
}

export interface MergePullRequestInput {
  readonly repoSlug: string
  readonly prNumber: number
  readonly mergeMethod?: PullRequestMergeMethod | undefined
  readonly commitTitle?: string | undefined
  readonly sha?: string | undefined
  readonly idempotencyKey?: string | undefined
  readonly allowedPathGlobs?: ReadonlyArray<string> | undefined
  readonly forbiddenPathGlobs?: ReadonlyArray<string> | undefined
}

export interface SubmitReviewInput {
  readonly repoSlug: string
  readonly prNumber: number
  readonly verdict: PullRequestReviewVerdict
  readonly body: string
  readonly comments: ReadonlyArray<InlineReviewCommentInput>
}

export interface SubmitReviewResult {
  readonly reviewId: string | null
  readonly verdict: PullRequestReviewVerdict
  readonly commentCount: number
}

export interface AddPrCommentInput {
  readonly repoSlug: string
  readonly prNumber: number
  readonly body: string
}

export interface AddPrCommentResult {
  readonly id: string
  readonly url: string | null
}

export interface ReplyReviewThreadInput {
  readonly repoSlug: string
  readonly prNumber: number
  readonly threadId: string
  readonly body: string
}

export interface ResolveReviewThreadInput {
  readonly repoSlug: string
  readonly prNumber: number
  readonly threadId: string
  readonly resolved: boolean
}

export interface UpdateReviewersInput {
  readonly repoSlug: string
  readonly prNumber: number
  readonly add?: ReadonlyArray<string> | undefined
  readonly remove?: ReadonlyArray<string> | undefined
}

export interface UpdateLabelsInput {
  readonly repoSlug: string
  readonly prNumber: number
  readonly labels: ReadonlyArray<string>
}

export interface ResolveForgeTokenContext extends ResolveGitHubTokenContext {
  readonly explicitToken?: string | undefined
}

export type CommitStatusState = GitHubCommitStatusState

export interface SourceControlDriverApi {
  readonly kind: SourceControlProviderKind
  readonly host: string
  readonly resolveToken: (
    accountId: string,
    ctx?: ResolveForgeTokenContext | undefined
  ) => Effect.Effect<string | null, never>
  readonly createPullRequest: (
    token: string,
    input: CreatePullRequestInput
  ) => Effect.Effect<SyncedPullRequest, SourceControlError>
  readonly syncPullRequest: (
    token: string,
    input: SyncPullRequestInput
  ) => Effect.Effect<SyncedPullRequest, SourceControlError>
  readonly listPullRequests: (
    token: string,
    input: ListPullRequestsInput
  ) => Effect.Effect<ReadonlyArray<SyncedPullRequest>, SourceControlError>
  readonly getPullRequestDetail: (
    token: string,
    input: GetPullRequestDetailInput
  ) => Effect.Effect<PullRequestDetail, SourceControlError>
  readonly getPullRequestDiff: (
    token: string,
    input: GetPullRequestDetailInput
  ) => Effect.Effect<PullRequestDiffBundle, SourceControlError>
  readonly submitReview: (
    token: string,
    input: SubmitReviewInput
  ) => Effect.Effect<SubmitReviewResult, SourceControlError>
  readonly addComment: (
    token: string,
    input: AddPrCommentInput
  ) => Effect.Effect<AddPrCommentResult, SourceControlError>
  readonly replyToReviewThread: (
    token: string,
    input: ReplyReviewThreadInput
  ) => Effect.Effect<AddPrCommentResult, SourceControlError>
  readonly setReviewThreadResolution: (
    token: string,
    input: ResolveReviewThreadInput
  ) => Effect.Effect<{ readonly threadId: string; readonly resolved: boolean }, SourceControlError>
  readonly updateReviewers: (
    token: string,
    input: UpdateReviewersInput
  ) => Effect.Effect<{ readonly reviewers: ReadonlyArray<string> }, SourceControlError>
  readonly updateLabels: (
    token: string,
    input: UpdateLabelsInput
  ) => Effect.Effect<{ readonly labels: ReadonlyArray<string> }, SourceControlError>
  readonly mergePullRequest: (
    token: string,
    input: MergePullRequestInput
  ) => Effect.Effect<MergeGitHubPrResult, SourceControlError>
  readonly publishCommitStatus: (
    token: string,
    input: PublishCommitStatusInput
  ) => Effect.Effect<PublishedCommitStatus, SourceControlError>
  readonly listPullRequestFiles: (
    token: string,
    input: ListPullRequestFilesInput
  ) => Effect.Effect<ReadonlyArray<string>, SourceControlError>
  readonly checkPullRequestPathPolicy: (
    token: string,
    input: CheckPullRequestPathPolicyInput
  ) => Effect.Effect<PullRequestPathPolicyReport, SourceControlError>
  readonly evaluatePrAutomation: (
    existing: ProjectPullRequest,
    synced: SyncedPullRequest
  ) => PrAutomationDirective
}

/**
 * Single pluggable SourceControlDriver Effect Service tag (used when binding a single
 * driver directly, e.g. in driver-focused tests or per-forge pipelines).
 */
export class SourceControlDriver extends Context.Service<
  SourceControlDriver,
  SourceControlDriverApi
>()("openagents/SourceControlDriver") {}

export interface SourceControlRegistryApi {
  readonly getDriver: (kind: SourceControlProviderKind) => SourceControlDriverApi
  readonly resolveDriver: (input: {
    readonly provider?: SourceControlProviderKind | string | undefined
    readonly url?: string | undefined
    readonly repoSlug?: string | undefined
  }) => SourceControlDriverApi
  readonly listDrivers: () => ReadonlyArray<SourceControlDriverApi>
}

/**
 * Multi-forge SourceControlRegistry routing operations to GitHub or GitLab drivers.
 */
export class SourceControlRegistry extends Context.Service<
  SourceControlRegistry,
  SourceControlRegistryApi
>()("openagents/SourceControlRegistry") {
  static readonly make = (drivers: {
    readonly github: SourceControlDriverApi
    readonly gitlab: SourceControlDriverApi
  }): SourceControlRegistryApi => ({
    getDriver: (kind) => (kind === "gitlab" ? drivers.gitlab : drivers.github),
    resolveDriver: (input) => {
      const kind = detectSourceControlProvider(input)
      return kind === "gitlab" ? drivers.gitlab : drivers.github
    },
    listDrivers: () => [drivers.github, drivers.gitlab]
  })

  static readonly layerFromDrivers = (drivers: {
    readonly github: SourceControlDriverApi
    readonly gitlab: SourceControlDriverApi
  }): Layer.Layer<SourceControlRegistry> =>
    Layer.succeed(SourceControlRegistry, SourceControlRegistry.make(drivers))
}
