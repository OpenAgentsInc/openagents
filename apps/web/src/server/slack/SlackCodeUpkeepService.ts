import { randomUUID } from "node:crypto"
import {
  type CheckSuiteSummary,
  checkPullRequestDescriptionQuality,
  DEFAULT_EVENT_COALESCE_WAIT_MS,
  evaluateAllCheckSuitesPassed,
  evaluateMergeConflictWakeDecision,
  type NormalizedProviderEvent,
  type QuietTurnNoteRecord
} from "@openagentsinc/shared/slack-watches-automations.ts"

export interface TrackedPullRequestRecord {
  readonly prKey: string // `${repoLower}#${number}`
  readonly teamId: string
  readonly conversationKey: string
  readonly channelId: string
  readonly threadTs: string
  readonly repo: string
  readonly number: number
  readonly title: string
  readonly headBranch: string
  readonly baseBranch: string
  readonly headSha: string
  readonly isDraft: boolean
  readonly isApproved: boolean
  readonly state: "open" | "merged" | "closed"
  readonly hasConflict: boolean
  readonly conflictMarkedUntilMs?: number | undefined
  readonly stackedBelowPrNumber?: number | undefined
  readonly stackChain: ReadonlyArray<number>
  readonly requesterAccountId: string
  readonly requesterSlackUserId: string
  readonly lastHumanActivityMs: number
  readonly lastConflictWakeMs?: number | undefined
  readonly lastConflictWakeHeadSha?: string | undefined
  readonly consecutiveAutomatedFixes: number
  readonly keepFixingInboxOpen: boolean
  readonly dismissedConflictAsks: boolean
  readonly passedEmittedForHeadSha?: string | undefined
  readonly costUsdMicros: number
  readonly createdAtMs: number
  readonly mergedAtMs?: number | undefined
  readonly updatedAtMs: number
}

export interface CodeInboxItem {
  readonly itemId: string
  readonly teamId: string
  readonly conversationKey: string
  readonly subjectKind: "pr_review" | "pr_ready_to_merge" | "pr_keep_fixing" | "issue_start_impl"
  readonly subjectId: string
  readonly label: string
  readonly askLabel: string
  readonly assigneeAccountId: string
  readonly status: "open" | "done" | "dismissed"
  readonly closedReason?: string | undefined
  readonly createdAtMs: number
  readonly closedAtMs?: number | undefined
}

export interface BatchConversationChangeInput {
  readonly inboxItems: ReadonlyArray<
    | {
        readonly op: "open"
        readonly teamId: string
        readonly conversationKey: string
        readonly subjectKind: CodeInboxItem["subjectKind"]
        readonly subjectId: string
        readonly label: string
        readonly askLabel: string
        readonly assigneeAccountId: string
      }
    | {
        readonly op: "close"
        readonly conversationKey: string
        readonly subjectId: string
        readonly status: "done" | "dismissed"
        readonly reason: string
      }
  >
}

export interface CoalescedWakeBatch {
  readonly conversationKey: string
  readonly events: ReadonlyArray<NormalizedProviderEvent>
  readonly guidanceLines: ReadonlyArray<string>
}

export interface SlackCodeUpkeepService {
  readonly assertSafeGitWrite: (opts: {
    readonly repo: string
    readonly defaultBranch?: string | undefined
    readonly targetBranch: string
    readonly operation: "push" | "create_pr" | "merge_pr"
    readonly description?: string | undefined
  }) => { readonly allowed: boolean; readonly error?: string | undefined; readonly repairGuidance?: string | undefined }
  readonly registerCreatedPullRequest: (opts: {
    readonly teamId: string
    readonly conversationKey: string
    readonly channelId: string
    readonly threadTs: string
    readonly repo: string
    readonly number: number
    readonly title: string
    readonly headBranch: string
    readonly baseBranch: string
    readonly headSha: string
    readonly isDraft?: boolean | undefined
    readonly requesterAccountId: string
    readonly requesterSlackUserId: string
    readonly nowMs?: number | undefined
  }) => TrackedPullRequestRecord
  readonly registerFiledIssueForFollowup: (opts: {
    readonly teamId: string
    readonly conversationKey: string
    readonly repo: string
    readonly issueNumber: number
    readonly title: string
    readonly requesterAccountId: string
    readonly alreadyRequestedImplementation: boolean
    readonly isAutomatedOrChildRun: boolean
  }) => CodeInboxItem | undefined
  readonly recordQuietNoReply: (opts: {
    readonly conversationKey: string
    readonly eventType: string
    readonly note: string
  }) => QuietTurnNoteRecord
  readonly listQuietNotes: (conversationKey: string) => ReadonlyArray<QuietTurnNoteRecord>
  readonly ingestPullRequestWebhook: (opts: {
    readonly repo: string
    readonly number: number
    readonly eventName: string
    readonly headSha?: string | undefined
    readonly checkSuites?: ReadonlyArray<CheckSuiteSummary> | undefined
    readonly mergeableState?: "mergeable" | "conflicting" | "unknown" | undefined
    readonly isHumanActivity?: boolean | undefined
    readonly nowMs?: number | undefined
  }) => {
    readonly startedModelTurn: boolean
    readonly promotedReadyForReview: boolean
    readonly emittedEvents: ReadonlyArray<NormalizedProviderEvent>
    readonly guidance: ReadonlyArray<string>
  }
  readonly handleKeepFixingAction: (opts: {
    readonly repo: string
    readonly number: number
    readonly action: "keep_fixing" | "dismiss"
    readonly nowMs?: number | undefined
  }) => { readonly dispatchedConflictFix: boolean; readonly pr?: TrackedPullRequestRecord | undefined }
  readonly enqueueCoalescedEvent: (
    conversationKey: string,
    event: NormalizedProviderEvent,
    guidance?: string | undefined
  ) => void
  readonly flushCoalescedEventsNow: (conversationKey?: string | undefined) => ReadonlyArray<CoalescedWakeBatch>
  readonly applyConversationChanges: (batch: BatchConversationChangeInput) => {
    readonly ok: boolean
    readonly error?: string | undefined
  }
  readonly listInboxItems: (teamId: string, status?: CodeInboxItem["status"]) => ReadonlyArray<CodeInboxItem>
  readonly listPullRequests: (teamId: string, repo?: string | undefined) => ReadonlyArray<TrackedPullRequestRecord>
  readonly addPullRequestCostMicros: (repo: string, number: number, deltaMicros: number) => void
}

const DEFAULT_PR_EVENT_GUIDANCE: Readonly<Record<string, string>> = {
  "pull_request.checks.failed":
    "Run the failing test locally before pushing a fix. Fix only failures caused by this pull request, and never skip or disable a check.",
  "pull_request.review.changes_requested":
    "Summarize actionable review feedback first, address requested code changes on the PR branch, and stay quiet unless a human decision is needed."
}

export const makeSlackCodeUpkeepService = (opts?: {
  readonly eventWaitMs?: number | undefined
  readonly onWakeBatchReady?: ((batch: CoalescedWakeBatch) => void) | undefined
}): SlackCodeUpkeepService => {
  const waitMs = opts?.eventWaitMs ?? DEFAULT_EVENT_COALESCE_WAIT_MS
  const prs = new Map<string, TrackedPullRequestRecord>()
  const quietNotesByConv = new Map<string, Array<QuietTurnNoteRecord>>()
  const inboxById = new Map<string, CodeInboxItem>()
  const pendingCoalesce = new Map<
    string,
    {
      events: Array<NormalizedProviderEvent>
      guidance: Set<string>
      timer?: ReturnType<typeof setTimeout> | undefined
    }
  >()

  const prKeyOf = (repo: string, num: number): string => `${repo.trim().toLowerCase()}#${num}`

  const applyConversationChanges: SlackCodeUpkeepService["applyConversationChanges"] = (batch) => {
    if (batch.inboxItems.length > 100) {
      return { ok: false, error: "Batch exceeds maximum of 100 conversation change entries." }
    }
    for (const item of batch.inboxItems) {
      if (!item.conversationKey || !item.subjectId) {
        return { ok: false, error: "Invalid entry in conversationChanges batch; no entries saved." }
      }
    }
    const now = Date.now()
    for (const entry of batch.inboxItems) {
      if (entry.op === "open") {
        const dup = [...inboxById.values()].find(
          (x) =>
            x.conversationKey === entry.conversationKey &&
            x.subjectId === entry.subjectId &&
            x.subjectKind === entry.subjectKind &&
            x.status === "open"
        )
        if (!dup) {
          const itemId = `ibx_${randomUUID().slice(0, 12)}`
          inboxById.set(itemId, {
            itemId,
            teamId: entry.teamId,
            conversationKey: entry.conversationKey,
            subjectKind: entry.subjectKind,
            subjectId: entry.subjectId,
            label: entry.label,
            askLabel: entry.askLabel,
            assigneeAccountId: entry.assigneeAccountId,
            status: "open",
            createdAtMs: now
          })
        }
      } else {
        for (const [id, existing] of inboxById.entries()) {
          if (
            existing.conversationKey === entry.conversationKey &&
            existing.subjectId === entry.subjectId &&
            existing.status === "open"
          ) {
            inboxById.set(id, {
              ...existing,
              status: entry.status,
              closedReason: entry.reason,
              closedAtMs: now
            })
          }
        }
      }
    }
    return { ok: true }
  }

  const recordQuietNoReply: SlackCodeUpkeepService["recordQuietNoReply"] = (input) => {
    const rec: QuietTurnNoteRecord = {
      noteId: `qnote_${randomUUID().slice(0, 12)}`,
      conversationKey: input.conversationKey,
      eventType: input.eventType,
      summaryNote: input.note,
      postedToSlack: false,
      createdAtMs: Date.now()
    }
    const cur = quietNotesByConv.get(input.conversationKey) ?? []
    quietNotesByConv.set(input.conversationKey, [...cur, rec])
    return rec
  }

  const assertSafeGitWrite: SlackCodeUpkeepService["assertSafeGitWrite"] = (input) => {
    if (input.operation === "merge_pr") {
      return {
        allowed: false,
        error: "Merge is outside @OpenAgents's write allowlist; a human must merge pull requests.",
        repairGuidance: "Leave the pull request ready for human review and merge."
      }
    }
    const defaultBranch = (input.defaultBranch ?? "main").trim()
    const target = input.targetBranch.trim().replace(/^refs\/heads\//, "")
    if (target === defaultBranch || target === "main" || target === "master" || target === "production") {
      return {
        allowed: false,
        error: `Direct push to protected branch "${target}" is prohibited.`,
        repairGuidance: "Push a new `openagents/<topic>` feature branch and open a draft pull request."
      }
    }
    if (input.operation === "create_pr" && input.description !== undefined) {
      const quality = checkPullRequestDescriptionQuality(input.description)
      if (!quality.valid) {
        return {
          allowed: false,
          error: `Pull request description failed quality check: ${quality.violations.join(" ")}`,
          repairGuidance: quality.violations.join(" ")
        }
      }
    }
    return { allowed: true }
  }

  const registerCreatedPullRequest: SlackCodeUpkeepService["registerCreatedPullRequest"] = (
    input
  ) => {
    const now = input.nowMs ?? Date.now()
    const repoLower = input.repo.trim().toLowerCase()
    const key = prKeyOf(repoLower, input.number)

    // Detect stacked PR chain if baseBranch matches another open PR's headBranch in same repo
    const parentPr = [...prs.values()].find(
      (p) =>
        p.repo === repoLower &&
        p.state === "open" &&
        p.headBranch === input.baseBranch &&
        p.headBranch !== "main" &&
        p.headBranch !== "master" &&
        !p.stackChain.includes(input.number)
    )
    const stackChain = parentPr ? [...parentPr.stackChain, input.number] : [input.number]

    const rec: TrackedPullRequestRecord = {
      prKey: key,
      teamId: input.teamId,
      conversationKey: input.conversationKey,
      channelId: input.channelId,
      threadTs: input.threadTs,
      repo: repoLower,
      number: input.number,
      title: input.title,
      headBranch: input.headBranch,
      baseBranch: input.baseBranch,
      headSha: input.headSha,
      isDraft: input.isDraft ?? true,
      isApproved: false,
      state: "open",
      hasConflict: false,
      stackedBelowPrNumber: parentPr?.number,
      stackChain,
      requesterAccountId: input.requesterAccountId,
      requesterSlackUserId: input.requesterSlackUserId,
      lastHumanActivityMs: now,
      consecutiveAutomatedFixes: 0,
      keepFixingInboxOpen: false,
      dismissedConflictAsks: false,
      costUsdMicros: 0,
      createdAtMs: now,
      updatedAtMs: now
    }
    prs.set(key, rec)
    return rec
  }

  const registerFiledIssueForFollowup: SlackCodeUpkeepService["registerFiledIssueForFollowup"] = (
    input
  ) => {
    if (input.alreadyRequestedImplementation || input.isAutomatedOrChildRun) {
      return undefined
    }
    const subjectId = `${input.repo.toLowerCase()}#${input.issueNumber}`
    applyConversationChanges({
      inboxItems: [
        {
          op: "open",
          teamId: input.teamId,
          conversationKey: input.conversationKey,
          subjectKind: "issue_start_impl",
          subjectId,
          label: `${subjectId}: ${input.title}`,
          askLabel: "Start implementation thread?",
          assigneeAccountId: input.requesterAccountId
        }
      ]
    })
    return [...inboxById.values()].find(
      (i) => i.conversationKey === input.conversationKey && i.subjectId === subjectId
    )
  }

  const flushSingleBucket = (convKey: string): CoalescedWakeBatch | undefined => {
    const bucket = pendingCoalesce.get(convKey)
    if (!bucket || bucket.events.length === 0) return undefined
    if (bucket.timer) clearTimeout(bucket.timer)
    pendingCoalesce.delete(convKey)
    const batch: CoalescedWakeBatch = {
      conversationKey: convKey,
      events: [...bucket.events],
      guidanceLines: [...bucket.guidance]
    }
    opts?.onWakeBatchReady?.(batch)
    return batch
  }

  const enqueueCoalescedEvent: SlackCodeUpkeepService["enqueueCoalescedEvent"] = (
    conversationKey,
    event,
    guidance
  ) => {
    let bucket = pendingCoalesce.get(conversationKey)
    if (!bucket) {
      bucket = { events: [], guidance: new Set<string>() }
      pendingCoalesce.set(conversationKey, bucket)
    }
    bucket.events.push(event)
    const defaultGuid = DEFAULT_PR_EVENT_GUIDANCE[event.eventName]
    if (defaultGuid) bucket.guidance.add(defaultGuid)
    if (guidance) bucket.guidance.add(guidance)

    if (waitMs <= 0) {
      flushSingleBucket(conversationKey)
      return
    }
    if (!bucket.timer) {
      bucket.timer = setTimeout(() => {
        flushSingleBucket(conversationKey)
      }, waitMs)
      bucket.timer.unref?.()
    }
  }

  const flushCoalescedEventsNow: SlackCodeUpkeepService["flushCoalescedEventsNow"] = (
    conversationKey
  ) => {
    if (conversationKey) {
      const single = flushSingleBucket(conversationKey)
      return single ? [single] : []
    }
    const batches: Array<CoalescedWakeBatch> = []
    for (const key of [...pendingCoalesce.keys()]) {
      const b = flushSingleBucket(key)
      if (b) batches.push(b)
    }
    return batches
  }

  const ingestPullRequestWebhook: SlackCodeUpkeepService["ingestPullRequestWebhook"] = (input) => {
    const now = input.nowMs ?? Date.now()
    const key = prKeyOf(input.repo, input.number)
    let pr = prs.get(key)
    if (!pr) {
      return {
        startedModelTurn: false,
        promotedReadyForReview: false,
        emittedEvents: [],
        guidance: []
      }
    }

    const nextHeadSha = input.headSha ?? pr.headSha
    const headAdvanced = nextHeadSha !== pr.headSha
    if (input.isHumanActivity) {
      pr = {
        ...pr,
        lastHumanActivityMs: now,
        consecutiveAutomatedFixes: 0,
        updatedAtMs: now
      }
    }
    if (headAdvanced) {
      pr = { ...pr, headSha: nextHeadSha, updatedAtMs: now }
    }

    const emitted: Array<NormalizedProviderEvent> = []
    const guidance: Array<string> = []
    let promotedReady = false
    let startedModelTurn = false

    // Quiet transitions: ZERO model turns!
    if (
      input.eventName === "pull_request.review.approved" ||
      input.eventName === "pull_request.approved"
    ) {
      pr = { ...pr, isApproved: true, updatedAtMs: now }
      prs.set(key, pr)
      recordQuietNoReply({
        conversationKey: pr.conversationKey,
        eventType: input.eventName,
        note: `Pull request ${pr.prKey} was approved.`
      })
      if (!pr.hasConflict) {
        applyConversationChanges({
          inboxItems: [
            {
              op: "close",
              conversationKey: pr.conversationKey,
              subjectId: pr.prKey,
              status: "done",
              reason: "approved"
            },
            {
              op: "open",
              teamId: pr.teamId,
              conversationKey: pr.conversationKey,
              subjectKind: "pr_ready_to_merge",
              subjectId: pr.prKey,
              label: `${pr.prKey}: ${pr.title}`,
              askLabel: "Ready to merge",
              assigneeAccountId: pr.requesterAccountId
            }
          ]
        })
      }
      return { startedModelTurn: false, promotedReadyForReview: false, emittedEvents: [], guidance: [] }
    }

    if (input.eventName === "pull_request.closed_unmerged") {
      pr = { ...pr, state: "closed", updatedAtMs: now }
      prs.set(key, pr)
      recordQuietNoReply({
        conversationKey: pr.conversationKey,
        eventType: input.eventName,
        note: `Pull request ${pr.prKey} closed without merging.`
      })
      applyConversationChanges({
        inboxItems: [
          {
            op: "close",
            conversationKey: pr.conversationKey,
            subjectId: pr.prKey,
            status: "done",
            reason: "closed_unmerged"
          }
        ]
      })
      return { startedModelTurn: false, promotedReadyForReview: false, emittedEvents: [], guidance: [] }
    }

    if (input.eventName === "pull_request.merged") {
      pr = { ...pr, state: "merged", mergedAtMs: now, updatedAtMs: now }
      prs.set(key, pr)
      applyConversationChanges({
        inboxItems: [
          {
            op: "close",
            conversationKey: pr.conversationKey,
            subjectId: pr.prKey,
            status: "done",
            reason: "merged"
          }
        ]
      })
      const ev: NormalizedProviderEvent = {
        provider: "github",
        eventName: "pull_request.merged",
        resourceId: pr.prKey,
        scopeFields: { repo: pr.repo, pull_request: pr.number, head_sha: pr.headSha },
        rawSummary: `Pull request ${pr.prKey} merged.`
      }
      emitted.push(ev)
      enqueueCoalescedEvent(pr.conversationKey, ev)
      return { startedModelTurn: true, promotedReadyForReview: false, emittedEvents: emitted, guidance }
    }

    // Check suite aggregation
    if (input.checkSuites && input.checkSuites.length > 0) {
      const checkRes = evaluateAllCheckSuitesPassed(input.checkSuites)
      if (checkRes.hasFailures) {
        const ev: NormalizedProviderEvent = {
          provider: "github",
          eventName: "pull_request.checks.failed",
          resourceId: pr.prKey,
          scopeFields: {
            repo: pr.repo,
            pull_request: pr.number,
            head_sha: pr.headSha,
            is_draft: pr.isDraft
          },
          rawSummary: `Checks failed on ${pr.prKey} (${pr.headSha.slice(0, 7)}).`
        }
        const g = DEFAULT_PR_EVENT_GUIDANCE["pull_request.checks.failed"]!
        emitted.push(ev)
        guidance.push(g)
        enqueueCoalescedEvent(pr.conversationKey, ev, g)
        startedModelTurn = true
      } else if (checkRes.allPassed && pr.passedEmittedForHeadSha !== pr.headSha) {
        pr = { ...pr, passedEmittedForHeadSha: pr.headSha, updatedAtMs: now }
        // Passing checks wake ONLY a draft PR so it can be marked ready & assigned to requester!
        if (pr.isDraft) {
          pr = { ...pr, isDraft: false, updatedAtMs: now }
          promotedReady = true
          applyConversationChanges({
            inboxItems: [
              {
                op: "open",
                teamId: pr.teamId,
                conversationKey: pr.conversationKey,
                subjectKind: "pr_review",
                subjectId: pr.prKey,
                label: `${pr.prKey}: ${pr.title}`,
                askLabel: "Review",
                assigneeAccountId: pr.requesterAccountId
              }
            ]
          })
          const ev: NormalizedProviderEvent = {
            provider: "github",
            eventName: "pull_request.checks.passed",
            resourceId: pr.prKey,
            scopeFields: { repo: pr.repo, pull_request: pr.number, head_sha: pr.headSha },
            rawSummary: `All check suites passed on draft ${pr.prKey}; promoted ready for requester review.`
          }
          emitted.push(ev)
          enqueueCoalescedEvent(pr.conversationKey, ev)
          startedModelTurn = true
        }
      }
    }

    // Synthetic merge-conflict & resolved detection
    if (input.mergeableState === "conflicting" && !pr.dismissedConflictAsks) {
      pr = {
        ...pr,
        hasConflict: true,
        conflictMarkedUntilMs: now + 30 * 24 * 60 * 60 * 1000,
        updatedAtMs: now
      }
      const conflictDecision = evaluateMergeConflictWakeDecision({
        isDraft: pr.isDraft,
        isApproved: pr.isApproved,
        nowMs: now,
        lastHumanActivityMs: pr.lastHumanActivityMs,
        lastConflictWakeMs: pr.lastConflictWakeMs,
        lastConflictWakeHeadSha: pr.lastConflictWakeHeadSha,
        currentHeadSha: pr.headSha,
        consecutiveAutomatedFixesWithoutHuman: pr.consecutiveAutomatedFixes
      })
      if (conflictDecision === "wake_agent") {
        const conflictGuid =
          pr.stackChain.length > 1
            ? `Restack stacked pull request ${pr.prKey} cleanly with \`gh stack rebase\` to preserve linear stack history.`
            : `Resolve conflicts on ${pr.prKey} by merging \`${pr.baseBranch}\` (do not force-rebase standalone review branches).`
        pr = {
          ...pr,
          lastConflictWakeMs: now,
          lastConflictWakeHeadSha: pr.headSha,
          consecutiveAutomatedFixes: pr.consecutiveAutomatedFixes + 1,
          updatedAtMs: now
        }
        const ev: NormalizedProviderEvent = {
          provider: "github",
          eventName: "pull_request.merge_conflict",
          resourceId: pr.prKey,
          scopeFields: {
            repo: pr.repo,
            pull_request: pr.number,
            base_branch: pr.baseBranch,
            head_sha: pr.headSha
          },
          rawSummary: `Merge conflict detected on ${pr.prKey} against ${pr.baseBranch}.`
        }
        emitted.push(ev)
        guidance.push(conflictGuid)
        enqueueCoalescedEvent(pr.conversationKey, ev, conflictGuid)
        startedModelTurn = true
      } else if (conflictDecision === "ask_keep_fixing" && !pr.keepFixingInboxOpen) {
        pr = { ...pr, keepFixingInboxOpen: true, updatedAtMs: now }
        applyConversationChanges({
          inboxItems: [
            {
              op: "open",
              teamId: pr.teamId,
              conversationKey: pr.conversationKey,
              subjectKind: "pr_keep_fixing",
              subjectId: pr.prKey,
              label: `${pr.prKey}: Merge conflict still unresolved`,
              askLabel: "Keep fixing",
              assigneeAccountId: pr.requesterAccountId
            }
          ]
        })
      }
    } else if (input.mergeableState === "mergeable" && pr.hasConflict) {
      pr = {
        ...pr,
        hasConflict: false,
        conflictMarkedUntilMs: undefined,
        keepFixingInboxOpen: false,
        updatedAtMs: now
      }
      applyConversationChanges({
        inboxItems: [
          {
            op: "close",
            conversationKey: pr.conversationKey,
            subjectId: pr.prKey,
            status: "done",
            reason: "conflict_resolved"
          }
        ]
      })
      if (pr.isApproved) {
        applyConversationChanges({
          inboxItems: [
            {
              op: "open",
              teamId: pr.teamId,
              conversationKey: pr.conversationKey,
              subjectKind: "pr_ready_to_merge",
              subjectId: pr.prKey,
              label: `${pr.prKey}: ${pr.title}`,
              askLabel: "Ready to merge",
              assigneeAccountId: pr.requesterAccountId
            }
          ]
        })
      }
      const ev: NormalizedProviderEvent = {
        provider: "github",
        eventName: "pull_request.merge_conflict.resolved",
        resourceId: pr.prKey,
        scopeFields: { repo: pr.repo, pull_request: pr.number, head_sha: pr.headSha },
        rawSummary: `Merge conflict resolved on ${pr.prKey}.`
      }
      emitted.push(ev)
    }

    if (input.eventName === "pull_request.review.changes_requested") {
      const g = DEFAULT_PR_EVENT_GUIDANCE["pull_request.review.changes_requested"]!
      const ev: NormalizedProviderEvent = {
        provider: "github",
        eventName: input.eventName,
        resourceId: pr.prKey,
        scopeFields: { repo: pr.repo, pull_request: pr.number, head_sha: pr.headSha },
        rawSummary: `Reviewer requested changes on ${pr.prKey}.`
      }
      emitted.push(ev)
      guidance.push(g)
      enqueueCoalescedEvent(pr.conversationKey, ev, g)
      startedModelTurn = true
    }

    prs.set(key, pr)
    return {
      startedModelTurn,
      promotedReadyForReview: promotedReady,
      emittedEvents: emitted,
      guidance
    }
  }

  const handleKeepFixingAction: SlackCodeUpkeepService["handleKeepFixingAction"] = (input) => {
    const now = input.nowMs ?? Date.now()
    const key = prKeyOf(input.repo, input.number)
    const pr = prs.get(key)
    if (!pr || pr.isDraft || !pr.hasConflict) {
      return { dispatchedConflictFix: false, pr }
    }
    if (input.action === "dismiss") {
      const updated: TrackedPullRequestRecord = {
        ...pr,
        keepFixingInboxOpen: false,
        dismissedConflictAsks: true,
        updatedAtMs: now
      }
      prs.set(key, updated)
      applyConversationChanges({
        inboxItems: [
          {
            op: "close",
            conversationKey: pr.conversationKey,
            subjectId: pr.prKey,
            status: "dismissed",
            reason: "dismissed_by_requester"
          }
        ]
      })
      return { dispatchedConflictFix: false, pr: updated }
    }

    const updated: TrackedPullRequestRecord = {
      ...pr,
      keepFixingInboxOpen: false,
      lastHumanActivityMs: now,
      consecutiveAutomatedFixes: 1,
      lastConflictWakeMs: now,
      lastConflictWakeHeadSha: pr.headSha,
      updatedAtMs: now
    }
    prs.set(key, updated)
    applyConversationChanges({
      inboxItems: [
        {
          op: "close",
          conversationKey: pr.conversationKey,
          subjectId: pr.prKey,
          status: "done",
          reason: "keep_fixing_clicked"
        }
      ]
    })
    const ev: NormalizedProviderEvent = {
      provider: "github",
      eventName: "pull_request.merge_conflict",
      resourceId: pr.prKey,
      scopeFields: {
        repo: pr.repo,
        pull_request: pr.number,
        base_branch: pr.baseBranch,
        head_sha: pr.headSha
      },
      rawSummary: `Requester clicked Keep fixing on ${pr.prKey}.`
    }
    enqueueCoalescedEvent(pr.conversationKey, ev)
    return { dispatchedConflictFix: true, pr: updated }
  }

  const listQuietNotes: SlackCodeUpkeepService["listQuietNotes"] = (conversationKey) =>
    quietNotesByConv.get(conversationKey) ?? []

  const listInboxItems: SlackCodeUpkeepService["listInboxItems"] = (teamId, status) =>
    [...inboxById.values()]
      .filter((i) => i.teamId === teamId && (status === undefined || i.status === status))
      .sort((a, b) => b.createdAtMs - a.createdAtMs)

  const listPullRequests: SlackCodeUpkeepService["listPullRequests"] = (teamId, repo) =>
    [...prs.values()]
      .filter(
        (p) =>
          p.teamId === teamId &&
          (repo === undefined || p.repo === repo.trim().toLowerCase())
      )
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs)

  const addPullRequestCostMicros: SlackCodeUpkeepService["addPullRequestCostMicros"] = (
    repo,
    number,
    deltaMicros
  ) => {
    const key = prKeyOf(repo, number)
    const pr = prs.get(key)
    if (!pr || deltaMicros <= 0) return
    prs.set(key, { ...pr, costUsdMicros: pr.costUsdMicros + deltaMicros })
  }

  return {
    assertSafeGitWrite,
    registerCreatedPullRequest,
    registerFiledIssueForFollowup,
    recordQuietNoReply,
    listQuietNotes,
    ingestPullRequestWebhook,
    handleKeepFixingAction,
    enqueueCoalescedEvent,
    flushCoalescedEventsNow,
    applyConversationChanges,
    listInboxItems,
    listPullRequests,
    addPullRequestCostMicros
  }
}
