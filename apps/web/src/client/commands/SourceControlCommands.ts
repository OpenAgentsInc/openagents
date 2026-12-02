import { Command, UiSchema } from "effect/ui"
import { Effect, Layer, Schema } from "effect"
import { IssueTrackerKind } from "@openagentsinc/shared/issue-trackers.ts"
import {
  InlineReviewCommentInput,
  PullRequestReviewGuideResult,
  PullRequestReviewVerdict
} from "@openagentsinc/shared/source-control.ts"
import { ProjectThreadSummary } from "@openagentsinc/shared/teams-projects.ts"

export const SourceControlActionAck = UiSchema.TaggedEnum({
  Ok: { message: Schema.optional(Schema.String) },
  Failed: { message: Schema.String }
})
export type SourceControlActionAck = typeof SourceControlActionAck.Type

export const GenerateReviewGuideAck = UiSchema.TaggedEnum({
  Generated: { result: PullRequestReviewGuideResult },
  Failed: { message: Schema.String }
})
export type GenerateReviewGuideAck = typeof GenerateReviewGuideAck.Type

export const WorkOnItemAck = UiSchema.TaggedEnum({
  Spawned: { thread: ProjectThreadSummary },
  Failed: { message: Schema.String }
})
export type WorkOnItemAck = typeof WorkOnItemAck.Type

const extractError = async (res: Response, fallback: string): Promise<string> => {
  try {
    const json = (await res.json()) as { readonly error?: unknown; readonly message?: unknown }
    if (typeof json.error === "string" && json.error.trim().length > 0) return json.error.trim()
    if (typeof json.message === "string" && json.message.trim().length > 0) return json.message.trim()
  } catch {
    // ignore
  }
  return `${fallback} (HTTP ${res.status})`
}

const postJson = async (url: string, body: unknown): Promise<Response> =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body)
  })

const noopThread = (projectId: string, title: string, branchName: string): ProjectThreadSummary => ({
  conversationId: `conv-noop-${Date.now()}`,
  projectId,
  teamId: null,
  title,
  branchName,
  executionTarget: "cloud",
  desktopHostId: null,
  triageState: "working",
  triageSummary: title,
  blockedQuestion: null,
  progressDone: 0,
  progressTotal: 0,
  model: "claude-sonnet-4-5",
  effort: "medium",
  artifactCount: 0,
  unread: false,
  prs: [],
  createdAtMs: Date.now(),
  updatedAtMs: Date.now()
})

export class SubmitPrReviewCommand extends Command.Service<SubmitPrReviewCommand>()(
  "openagents/SubmitPrReview",
  {
    args: {
      projectId: Schema.String,
      prId: Schema.String,
      verdict: PullRequestReviewVerdict,
      body: Schema.String,
      comments: Schema.Array(InlineReviewCommentInput)
    },
    success: SourceControlActionAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, prId, verdict, body, comments }) =>
    Effect.promise(async (): Promise<SourceControlActionAck> => {
      try {
        const res = await postJson(
          `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}/reviews`,
          { verdict, body, comments }
        )
        if (!res.ok) {
          return SourceControlActionAck.Failed({ message: await extractError(res, "Failed to submit review") })
        }
        return SourceControlActionAck.Ok({ message: "Review submitted." })
      } catch (err) {
        return SourceControlActionAck.Failed({ message: err instanceof Error ? err.message : String(err) })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(SourceControlActionAck.Ok({ message: "Review submitted." }))
  )
}

export class AddPrCommentCommand extends Command.Service<AddPrCommentCommand>()(
  "openagents/AddPrComment",
  {
    args: {
      projectId: Schema.String,
      prId: Schema.String,
      body: Schema.String
    },
    success: SourceControlActionAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, prId, body }) =>
    Effect.promise(async (): Promise<SourceControlActionAck> => {
      try {
        const res = await postJson(
          `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}/comments`,
          { body }
        )
        if (!res.ok) {
          return SourceControlActionAck.Failed({ message: await extractError(res, "Failed to post comment") })
        }
        return SourceControlActionAck.Ok({ message: "Comment posted." })
      } catch (err) {
        return SourceControlActionAck.Failed({ message: err instanceof Error ? err.message : String(err) })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(SourceControlActionAck.Ok({ message: "Comment posted." }))
  )
}

export class ReplyPrReviewThreadCommand extends Command.Service<ReplyPrReviewThreadCommand>()(
  "openagents/ReplyPrReviewThread",
  {
    args: {
      projectId: Schema.String,
      prId: Schema.String,
      threadId: Schema.String,
      body: Schema.String
    },
    success: SourceControlActionAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, prId, threadId, body }) =>
    Effect.promise(async (): Promise<SourceControlActionAck> => {
      try {
        const res = await postJson(
          `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}/threads/${encodeURIComponent(threadId)}/reply`,
          { body }
        )
        if (!res.ok) {
          return SourceControlActionAck.Failed({ message: await extractError(res, "Failed to reply to review thread") })
        }
        return SourceControlActionAck.Ok({ message: "Reply posted." })
      } catch (err) {
        return SourceControlActionAck.Failed({ message: err instanceof Error ? err.message : String(err) })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(SourceControlActionAck.Ok({ message: "Reply posted." }))
  )
}

export class ResolvePrReviewThreadCommand extends Command.Service<ResolvePrReviewThreadCommand>()(
  "openagents/ResolvePrReviewThread",
  {
    args: {
      projectId: Schema.String,
      prId: Schema.String,
      threadId: Schema.String,
      resolved: Schema.Boolean
    },
    success: SourceControlActionAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, prId, threadId, resolved }) =>
    Effect.promise(async (): Promise<SourceControlActionAck> => {
      try {
        const res = await postJson(
          `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}/threads/${encodeURIComponent(threadId)}/resolve`,
          { resolved }
        )
        if (!res.ok) {
          return SourceControlActionAck.Failed({ message: await extractError(res, "Failed to update thread state") })
        }
        return SourceControlActionAck.Ok({ message: resolved ? "Thread resolved." : "Thread reopened." })
      } catch (err) {
        return SourceControlActionAck.Failed({ message: err instanceof Error ? err.message : String(err) })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(SourceControlActionAck.Ok({ message: "Thread updated." }))
  )
}

export class UpdatePrReviewersCommand extends Command.Service<UpdatePrReviewersCommand>()(
  "openagents/UpdatePrReviewers",
  {
    args: {
      projectId: Schema.String,
      prId: Schema.String,
      add: Schema.Array(Schema.String),
      remove: Schema.Array(Schema.String)
    },
    success: SourceControlActionAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, prId, add, remove }) =>
    Effect.promise(async (): Promise<SourceControlActionAck> => {
      try {
        const res = await postJson(
          `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}/reviewers`,
          { add, remove }
        )
        if (!res.ok) {
          return SourceControlActionAck.Failed({ message: await extractError(res, "Failed to update reviewers") })
        }
        return SourceControlActionAck.Ok({ message: "Reviewers updated." })
      } catch (err) {
        return SourceControlActionAck.Failed({ message: err instanceof Error ? err.message : String(err) })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(SourceControlActionAck.Ok({ message: "Reviewers updated." }))
  )
}

export class UpdatePrLabelsCommand extends Command.Service<UpdatePrLabelsCommand>()(
  "openagents/UpdatePrLabels",
  {
    args: {
      projectId: Schema.String,
      prId: Schema.String,
      labels: Schema.Array(Schema.String)
    },
    success: SourceControlActionAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, prId, labels }) =>
    Effect.promise(async (): Promise<SourceControlActionAck> => {
      try {
        const res = await postJson(
          `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}/labels`,
          { labels }
        )
        if (!res.ok) {
          return SourceControlActionAck.Failed({ message: await extractError(res, "Failed to update labels") })
        }
        return SourceControlActionAck.Ok({ message: "Labels updated." })
      } catch (err) {
        return SourceControlActionAck.Failed({ message: err instanceof Error ? err.message : String(err) })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(SourceControlActionAck.Ok({ message: "Labels updated." }))
  )
}

export class GeneratePrReviewGuideCommand extends Command.Service<GeneratePrReviewGuideCommand>()(
  "openagents/GeneratePrReviewGuide",
  {
    args: {
      projectId: Schema.String,
      prId: Schema.String,
      providerAccountId: Schema.optional(Schema.String),
      provider: Schema.optional(Schema.String),
      model: Schema.optional(Schema.String),
      instructions: Schema.optional(Schema.String)
    },
    success: GenerateReviewGuideAck,
    mode: "switch"
  }
) {
  static readonly layerBrowser = this.toLayer(
    ({ projectId, prId, providerAccountId, provider, model, instructions }) =>
      Effect.promise(async (): Promise<GenerateReviewGuideAck> => {
        try {
          const res = await postJson(
            `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}/review-guide`,
            {
              ...(providerAccountId ? { providerAccountId } : {}),
              ...(provider ? { provider } : {}),
              ...(model ? { model } : {}),
              ...(instructions ? { instructions } : {})
            }
          )
          if (!res.ok) {
            return GenerateReviewGuideAck.Failed({
              message: await extractError(res, "Failed to generate review guide")
            })
          }
          const json: unknown = await res.json()
          const result = Schema.decodeUnknownSync(PullRequestReviewGuideResult)(json)
          return GenerateReviewGuideAck.Generated({ result })
        } catch (err) {
          return GenerateReviewGuideAck.Failed({
            message: err instanceof Error ? err.message : String(err)
          })
        }
      })
  )

  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(
      GenerateReviewGuideAck.Generated({
        result: { guide: null, stale: false, currentHeadSha: null }
      })
    )
  )
}

export class WorkOnPrCommand extends Command.Service<WorkOnPrCommand>()(
  "openagents/WorkOnPr",
  {
    args: {
      projectId: Schema.String,
      prId: Schema.String,
      instruction: Schema.optional(Schema.String)
    },
    success: WorkOnItemAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, prId, instruction }) =>
    Effect.promise(async (): Promise<WorkOnItemAck> => {
      try {
        const res = await postJson(
          `/api/projects/${encodeURIComponent(projectId)}/prs/${encodeURIComponent(prId)}/work`,
          { ...(instruction ? { instruction } : {}) }
        )
        if (!res.ok) {
          return WorkOnItemAck.Failed({ message: await extractError(res, "Failed to start work on PR") })
        }
        const json = (await res.json()) as { thread?: unknown }
        const thread = Schema.decodeUnknownSync(ProjectThreadSummary)(json.thread)
        return WorkOnItemAck.Spawned({ thread })
      } catch (err) {
        return WorkOnItemAck.Failed({ message: err instanceof Error ? err.message : String(err) })
      }
    })
  )
  static readonly layerNoop = this.toLayer(({ projectId, prId }) =>
    Effect.succeed(WorkOnItemAck.Spawned({ thread: noopThread(projectId, `PR ${prId}`, `oa/pr-${prId}`) }))
  )
}

export class CreateIssueCommand extends Command.Service<CreateIssueCommand>()(
  "openagents/CreateIssue",
  {
    args: {
      projectId: Schema.String,
      tracker: IssueTrackerKind,
      scope: Schema.String,
      title: Schema.String,
      body: Schema.String,
      labels: Schema.Array(Schema.String)
    },
    success: SourceControlActionAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, tracker, scope, title, body, labels }) =>
    Effect.promise(async (): Promise<SourceControlActionAck> => {
      try {
        const res = await postJson(`/api/projects/${encodeURIComponent(projectId)}/issues`, {
          tracker,
          scope,
          title,
          body,
          labels
        })
        if (!res.ok) {
          return SourceControlActionAck.Failed({ message: await extractError(res, "Failed to create issue") })
        }
        return SourceControlActionAck.Ok({ message: "Issue created." })
      } catch (err) {
        return SourceControlActionAck.Failed({ message: err instanceof Error ? err.message : String(err) })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(SourceControlActionAck.Ok({ message: "Issue created." }))
  )
}

export class CommentIssueCommand extends Command.Service<CommentIssueCommand>()(
  "openagents/CommentIssue",
  {
    args: {
      projectId: Schema.String,
      tracker: IssueTrackerKind,
      scope: Schema.String,
      key: Schema.String,
      body: Schema.String,
      audience: Schema.Literals(["public", "internal"])
    },
    success: SourceControlActionAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, tracker, scope, key, body, audience }) =>
    Effect.promise(async (): Promise<SourceControlActionAck> => {
      try {
        const res = await postJson(
          `/api/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(tracker)}/${encodeURIComponent(key)}/comments`,
          { scope, body, audience }
        )
        if (!res.ok) {
          return SourceControlActionAck.Failed({ message: await extractError(res, "Failed to post issue comment") })
        }
        return SourceControlActionAck.Ok({ message: "Comment posted." })
      } catch (err) {
        return SourceControlActionAck.Failed({ message: err instanceof Error ? err.message : String(err) })
      }
    })
  )
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(SourceControlActionAck.Ok({ message: "Comment posted." }))
  )
}

export class TransitionIssueCommand extends Command.Service<TransitionIssueCommand>()(
  "openagents/TransitionIssue",
  {
    args: {
      projectId: Schema.String,
      tracker: IssueTrackerKind,
      scope: Schema.String,
      key: Schema.String,
      state: Schema.String
    },
    success: SourceControlActionAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(({ projectId, tracker, scope, key, state }) =>
    Effect.promise(async (): Promise<SourceControlActionAck> => {
      try {
        const res = await postJson(
          `/api/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(tracker)}/${encodeURIComponent(key)}/transition`,
          { scope, state }
        )
        if (!res.ok) {
          return SourceControlActionAck.Failed({ message: await extractError(res, "Failed to transition issue") })
        }
        return SourceControlActionAck.Ok({ message: `Issue moved to ${state}.` })
      } catch (err) {
        return SourceControlActionAck.Failed({ message: err instanceof Error ? err.message : String(err) })
      }
    })
  )
  static readonly layerNoop = this.toLayer((_,) =>
    Effect.succeed(SourceControlActionAck.Ok({ message: "Issue transitioned." }))
  )
}

export class WorkOnIssueCommand extends Command.Service<WorkOnIssueCommand>()(
  "openagents/WorkOnIssue",
  {
    args: {
      projectId: Schema.String,
      tracker: IssueTrackerKind,
      scope: Schema.String,
      key: Schema.String,
      displayKey: Schema.String,
      title: Schema.String,
      url: Schema.String,
      body: Schema.String
    },
    success: WorkOnItemAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(
    ({ projectId, tracker, scope, key, displayKey, title, url, body }) =>
      Effect.promise(async (): Promise<WorkOnItemAck> => {
        try {
          const res = await postJson(
            `/api/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(tracker)}/${encodeURIComponent(key)}/work`,
            { scope, displayKey, title, url, body }
          )
          if (!res.ok) {
            return WorkOnItemAck.Failed({ message: await extractError(res, "Failed to start work on issue") })
          }
          const json = (await res.json()) as { thread?: unknown }
          const thread = Schema.decodeUnknownSync(ProjectThreadSummary)(json.thread)
          return WorkOnItemAck.Spawned({ thread })
        } catch (err) {
          return WorkOnItemAck.Failed({ message: err instanceof Error ? err.message : String(err) })
        }
      })
  )
  static readonly layerNoop = this.toLayer(({ projectId, displayKey, title }) =>
    Effect.succeed(
      WorkOnItemAck.Spawned({
        thread: noopThread(projectId, `${displayKey}: ${title}`, `oa/${displayKey.toLowerCase().replace(/[^a-z0-9-]+/g, "-")}`)
      })
    )
  )
}

export class LinkIssueThreadCommand extends Command.Service<LinkIssueThreadCommand>()(
  "openagents/LinkIssueThread",
  {
    args: {
      projectId: Schema.String,
      tracker: IssueTrackerKind,
      scope: Schema.String,
      key: Schema.String,
      displayKey: Schema.String,
      issueTitle: Schema.String,
      issueUrl: Schema.String,
      conversationId: Schema.String,
      unlink: Schema.Boolean
    },
    success: SourceControlActionAck,
    mode: "queue"
  }
) {
  static readonly layerBrowser = this.toLayer(
    ({ projectId, tracker, scope, key, displayKey, issueTitle, issueUrl, conversationId, unlink }) =>
      Effect.promise(async (): Promise<SourceControlActionAck> => {
        try {
          const res = await postJson(
            `/api/projects/${encodeURIComponent(projectId)}/issues/${encodeURIComponent(tracker)}/${encodeURIComponent(key)}/link-thread`,
            { scope, displayKey, issueTitle, issueUrl, conversationId, unlink }
          )
          if (!res.ok) {
            return SourceControlActionAck.Failed({ message: await extractError(res, "Failed to link thread") })
          }
          return SourceControlActionAck.Ok({ message: unlink ? "Thread unlinked." : "Thread linked." })
        } catch (err) {
          return SourceControlActionAck.Failed({ message: err instanceof Error ? err.message : String(err) })
        }
      })
  )
  static readonly layerNoop = this.toLayer(() =>
    Effect.succeed(SourceControlActionAck.Ok({ message: "Thread link updated." }))
  )
}

export const SourceControlCommandsBrowser = Layer.mergeAll(
  SubmitPrReviewCommand.layerBrowser,
  AddPrCommentCommand.layerBrowser,
  ReplyPrReviewThreadCommand.layerBrowser,
  ResolvePrReviewThreadCommand.layerBrowser,
  UpdatePrReviewersCommand.layerBrowser,
  UpdatePrLabelsCommand.layerBrowser,
  GeneratePrReviewGuideCommand.layerBrowser,
  WorkOnPrCommand.layerBrowser,
  CreateIssueCommand.layerBrowser,
  CommentIssueCommand.layerBrowser,
  TransitionIssueCommand.layerBrowser,
  WorkOnIssueCommand.layerBrowser,
  LinkIssueThreadCommand.layerBrowser
)

export const SourceControlCommandsNoop = Layer.mergeAll(
  SubmitPrReviewCommand.layerNoop,
  AddPrCommentCommand.layerNoop,
  ReplyPrReviewThreadCommand.layerNoop,
  ResolvePrReviewThreadCommand.layerNoop,
  UpdatePrReviewersCommand.layerNoop,
  UpdatePrLabelsCommand.layerNoop,
  GeneratePrReviewGuideCommand.layerNoop,
  WorkOnPrCommand.layerNoop,
  CreateIssueCommand.layerNoop,
  CommentIssueCommand.layerNoop,
  TransitionIssueCommand.layerNoop,
  WorkOnIssueCommand.layerNoop,
  LinkIssueThreadCommand.layerNoop
)
