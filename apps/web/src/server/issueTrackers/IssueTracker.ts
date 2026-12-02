import { Context, Effect, Layer } from "effect"
import {
  IssueThreadLinkKey,
  type IssueDetail,
  type IssueLinkedThread,
  type IssueListStateFilter,
  type IssueState,
  type IssueSummary,
  type IssueTrackerKind
} from "@openagentsinc/shared/issue-trackers.ts"

export type IssueTrackerErrorReason =
  | "unauthenticated"
  | "not_found"
  | "rate_limited"
  | "validation"
  | "forbidden"
  | "failed"

const statusForReason = (reason: IssueTrackerErrorReason): number => {
  switch (reason) {
    case "unauthenticated":
      return 401
    case "forbidden":
      return 403
    case "not_found":
      return 404
    case "validation":
      return 400
    case "rate_limited":
      return 429
    case "failed":
      return 502
  }
}

export class IssueTrackerError {
  readonly _tag = "IssueTrackerError" as const
  readonly tracker: IssueTrackerKind
  readonly operation: string
  readonly reason: IssueTrackerErrorReason
  readonly status: number
  readonly message: string
  readonly retryAtMs?: number | undefined

  constructor(
    tracker: IssueTrackerKind,
    operation: string,
    reason: IssueTrackerErrorReason,
    message: string,
    opts?: { readonly status?: number | undefined; readonly retryAtMs?: number | undefined }
  ) {
    this.tracker = tracker
    this.operation = operation
    this.reason = reason
    this.message = message
    this.status = opts?.status ?? statusForReason(reason)
    if (opts?.retryAtMs !== undefined) {
      this.retryAtMs = opts.retryAtMs
    }
  }
}

export interface IssueTrackerCredential {
  readonly token: string
  readonly host?: string | undefined
  readonly email?: string | undefined
  readonly site?: string | undefined
}

export interface ListIssuesInput {
  readonly scope: string
  readonly state?: IssueListStateFilter | undefined
  readonly query?: string | undefined
  readonly labels?: ReadonlyArray<string> | undefined
  readonly assignee?: string | undefined
  readonly sort?: "updated" | "created" | undefined
  readonly limit?: number | undefined
  readonly cursor?: string | undefined
}

export interface ListIssuesPage {
  readonly items: ReadonlyArray<IssueSummary>
  readonly nextCursor: string | null
}

export interface GetIssueInput {
  readonly scope: string
  readonly key: string
}

export interface CreateIssueInput {
  readonly scope: string
  readonly title: string
  readonly body?: string | undefined
  readonly labels?: ReadonlyArray<string> | undefined
  readonly assignees?: ReadonlyArray<string> | undefined
}

export interface CreatedIssueResult {
  readonly key: string
  readonly displayKey: string
  readonly url: string
}

export interface CommentIssueInput {
  readonly scope: string
  readonly key: string
  readonly body: string
  readonly audience?: "public" | "internal" | undefined
}

export interface CommentIssueResult {
  readonly id: string
  readonly url: string | null
}

export interface TransitionIssueInput {
  readonly scope: string
  readonly key: string
  readonly state: string
}

export interface TransitionIssueResult {
  readonly key: string
  readonly state: IssueState
}

export interface IssueTrackerApi {
  readonly kind: IssueTrackerKind
  readonly displayName: string
  readonly defaultHost: string
  readonly listIssues: (
    credential: IssueTrackerCredential,
    input: ListIssuesInput
  ) => Effect.Effect<ListIssuesPage, IssueTrackerError>
  readonly getIssue: (
    credential: IssueTrackerCredential,
    input: GetIssueInput
  ) => Effect.Effect<IssueDetail, IssueTrackerError>
  readonly createIssue: (
    credential: IssueTrackerCredential,
    input: CreateIssueInput
  ) => Effect.Effect<CreatedIssueResult, IssueTrackerError>
  readonly addComment: (
    credential: IssueTrackerCredential,
    input: CommentIssueInput
  ) => Effect.Effect<CommentIssueResult, IssueTrackerError>
  readonly transitionIssue: (
    credential: IssueTrackerCredential,
    input: TransitionIssueInput
  ) => Effect.Effect<TransitionIssueResult, IssueTrackerError>
}

export class IssueTracker extends Context.Service<
  IssueTracker,
  IssueTrackerApi
>()("openagents/IssueTracker") {}

export interface IssueTrackerRegistryApi {
  readonly getTracker: (kind: IssueTrackerKind) => IssueTrackerApi
  readonly listTrackers: () => ReadonlyArray<IssueTrackerApi>
}

export class IssueTrackerRegistry extends Context.Service<
  IssueTrackerRegistry,
  IssueTrackerRegistryApi
>()("openagents/IssueTrackerRegistry") {
  static readonly make = (trackers: {
    readonly github: IssueTrackerApi
    readonly gitlab: IssueTrackerApi
    readonly linear: IssueTrackerApi
    readonly jira: IssueTrackerApi
  }): IssueTrackerRegistryApi => ({
    getTracker: (kind) => trackers[kind],
    listTrackers: () => [trackers.github, trackers.gitlab, trackers.linear, trackers.jira]
  })

  static readonly layerFromTrackers = (trackers: {
    readonly github: IssueTrackerApi
    readonly gitlab: IssueTrackerApi
    readonly linear: IssueTrackerApi
    readonly jira: IssueTrackerApi
  }): Layer.Layer<IssueTrackerRegistry> =>
    Layer.succeed(IssueTrackerRegistry, IssueTrackerRegistry.make(trackers))
}

// ---- Bidirectional Issue <-> Project Thread Linking Store ----

export interface IssueThreadLinkRecord {
  readonly projectId: string
  readonly tracker: IssueTrackerKind
  readonly scope: string
  readonly key: string
  readonly displayKey: string
  readonly issueTitle: string
  readonly issueUrl: string
  readonly conversationId: string
  readonly threadTitle: string
  readonly branchName?: string | undefined
  readonly linkedAtMs: number
}

export interface IssueThreadLinkStoreApi {
  readonly linkThread: (record: IssueThreadLinkRecord) => Effect.Effect<IssueThreadLinkRecord>
  readonly unlinkThread: (input: {
    readonly projectId: string
    readonly tracker: IssueTrackerKind
    readonly scope: string
    readonly key: string
    readonly conversationId: string
  }) => Effect.Effect<boolean>
  readonly listThreadsForIssue: (input: {
    readonly projectId: string
    readonly tracker: IssueTrackerKind
    readonly scope: string
    readonly key: string
  }) => Effect.Effect<ReadonlyArray<IssueLinkedThread>>
  readonly listIssuesForThread: (
    projectId: string,
    conversationId: string
  ) => Effect.Effect<ReadonlyArray<IssueThreadLinkRecord>>
  readonly listProjectLinks: (
    projectId: string
  ) => Effect.Effect<ReadonlyArray<IssueThreadLinkRecord>>
}

export class IssueThreadLinkStore extends Context.Service<
  IssueThreadLinkStore,
  IssueThreadLinkStoreApi
>()("openagents/IssueThreadLinkStore") {
  static readonly makeMemory = (): IssueThreadLinkStoreApi => {
    // Keyed by `${issueKey}::${conversationId}` for O(1) idempotent bidirectional lookup
    const byPair = new Map<string, IssueThreadLinkRecord>()

    const pairKey = (input: {
      readonly projectId: string
      readonly tracker: IssueTrackerKind
      readonly scope: string
      readonly key: string
      readonly conversationId: string
    }): string => `${IssueThreadLinkKey(input)}::${input.conversationId.trim()}`

    return IssueThreadLinkStore.of({
      linkThread: (record) =>
        Effect.sync(() => {
          const normalized: IssueThreadLinkRecord = {
            ...record,
            scope: record.scope.trim(),
            key: record.key.trim(),
            conversationId: record.conversationId.trim()
          }
          byPair.set(pairKey(normalized), normalized)
          return normalized
        }),
      unlinkThread: (input) =>
        Effect.sync(() => byPair.delete(pairKey(input))),
      listThreadsForIssue: (input) =>
        Effect.sync(() => {
          const prefix = `${IssueThreadLinkKey(input)}::`
          const out: Array<IssueLinkedThread> = []
          for (const [k, rec] of byPair.entries()) {
            if (!k.startsWith(prefix)) continue
            out.push({
              projectId: rec.projectId,
              conversationId: rec.conversationId,
              title: rec.threadTitle,
              ...(rec.branchName !== undefined ? { branchName: rec.branchName } : {}),
              linkedAtMs: rec.linkedAtMs
            })
          }
          return out.sort((a, b) => b.linkedAtMs - a.linkedAtMs)
        }),
      listIssuesForThread: (projectId, conversationId) =>
        Effect.sync(() => {
          const cleanProject = projectId.trim()
          const cleanConv = conversationId.trim()
          const out: Array<IssueThreadLinkRecord> = []
          for (const rec of byPair.values()) {
            if (rec.projectId === cleanProject && rec.conversationId === cleanConv) {
              out.push(rec)
            }
          }
          return out.sort((a, b) => b.linkedAtMs - a.linkedAtMs)
        }),
      listProjectLinks: (projectId) =>
        Effect.sync(() => {
          const cleanProject = projectId.trim()
          const out: Array<IssueThreadLinkRecord> = []
          for (const rec of byPair.values()) {
            if (rec.projectId === cleanProject) out.push(rec)
          }
          return out.sort((a, b) => b.linkedAtMs - a.linkedAtMs)
        })
    })
  }

  static readonly layerMemory: Layer.Layer<IssueThreadLinkStore> = Layer.sync(
    IssueThreadLinkStore,
    () => IssueThreadLinkStore.makeMemory()
  )
}
