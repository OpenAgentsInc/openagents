import type { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import { isConversationRunning, isNonEmptyConversation } from "@openagentsinc/shared/turn-recovery.ts"
import { filterSidebarConversations } from "@openagentsinc/shared/workspace-flags.ts"
import {
  formatSidebarRelativeAge,
  meaningfulWorkspaceName,
  type InboxThreadStatus,
  type LiveInboxThreadItem,
  type TriageInboxBucket
} from "@openagentsinc/ui/workbench"
import { TRIAGE_LABELS } from "../pages/projectUiShared.ts"

export const DEFAULT_DESKTOP_FOCUS_SUPPRESSION_WINDOW_MS = 30_000

export interface RemoteNotificationPresenceInput {
  readonly suppressIfComputerFocused?: boolean | undefined
  readonly desktopFocused?: boolean | undefined
  readonly lastDesktopInputAtMs?: number | null | undefined
  readonly nowMs?: number | undefined
  readonly focusGraceWindowMs?: number | undefined
}

/**
 * Presence gating for mobile/remote push alerts: when `suppressIfComputerFocused`
 * is enabled and the user is actively focused/typing on desktop within `<= 30s`,
 * duplicate remote push notifications are suppressed.
 */
export const shouldSuppressRemoteNotification = (
  input: RemoteNotificationPresenceInput
): boolean => {
  if (input.suppressIfComputerFocused !== true) return false
  if (input.desktopFocused === false) return false
  const now = input.nowMs ?? Date.now()
  const windowMs = Math.max(1_000, input.focusGraceWindowMs ?? DEFAULT_DESKTOP_FOCUS_SUPPRESSION_WINDOW_MS)
  if (typeof input.lastDesktopInputAtMs === "number" && Number.isFinite(input.lastDesktopInputAtMs)) {
    const elapsedMs = now - input.lastDesktopInputAtMs
    return elapsedMs >= -5_000 && elapsedMs <= windowMs
  }
  return input.desktopFocused === true
}

export type TriageApprovalDecision = "approve" | "reject"
export type TriageApprovalSource = "mobile" | "web" | "desktop"

export interface TriageApprovalClaimResult {
  readonly won: boolean
  readonly token: string
  readonly threadId: string
  readonly decision: TriageApprovalDecision
  readonly winnerSource: TriageApprovalSource
  readonly reason?: "already_resolved" | undefined
}

/**
 * Race-safe single-winner idempotency broker so tapping Approve/Reject on mobile/web
 * or resolving on desktop settles each `(threadId, approvalToken)` once cleanly.
 */
export class SingleWinnerApprovalBroker {
  private readonly settled = new Map<
    string,
    {
      readonly threadId: string
      readonly decision: TriageApprovalDecision
      readonly winnerSource: TriageApprovalSource
      readonly resolvedAtMs: number
    }
  >()

  makeToken(threadId: string, approvalKey?: string | number | null): string {
    const suffix =
      approvalKey !== undefined && approvalKey !== null && String(approvalKey).trim().length > 0
        ? String(approvalKey).trim()
        : "latest"
    return `apr:${threadId}:${suffix}`
  }

  claim(opts: {
    readonly threadId: string
    readonly token?: string | undefined
    readonly decision: TriageApprovalDecision
    readonly source: TriageApprovalSource
    readonly nowMs?: number | undefined
  }): TriageApprovalClaimResult {
    const token = opts.token?.trim() || this.makeToken(opts.threadId)
    const prior = this.settled.get(token)
    if (prior) {
      return {
        won: false,
        token,
        threadId: opts.threadId,
        decision: prior.decision,
        winnerSource: prior.winnerSource,
        reason: "already_resolved"
      }
    }
    this.settled.set(token, {
      threadId: opts.threadId,
      decision: opts.decision,
      winnerSource: opts.source,
      resolvedAtMs: opts.nowMs ?? Date.now()
    })
    return {
      won: true,
      token,
      threadId: opts.threadId,
      decision: opts.decision,
      winnerSource: opts.source
    }
  }

  isSettled(token: string): boolean {
    return this.settled.has(token)
  }
}

export type TriageConversationSummary = ConversationSummary & {
  readonly triageState?:
    | "working"
    | "waiting_on_user"
    | "needs_input"
    | "waiting"
    | "ready_for_review"
    | "review"
    | "resolved"
    | "idle"
    | string
    | undefined
  readonly pendingApprovalId?: string | null | undefined
}

export interface SessionMetaContext {
  readonly projectsById: ReadonlyMap<string, string>
  readonly teamsById: ReadonlyMap<string, string>
  readonly activeTeamName?: string | null | undefined
}

export const formatSessionContextLabel = (
  conv: Pick<ConversationSummary, "id" | "teamId" | "projectId" | "workspace">,
  ctx: SessionMetaContext
): string => {
  const projectName = conv.projectId ? (ctx.projectsById.get(conv.projectId)?.trim() ?? "") : ""
  const teamName = conv.teamId ? (ctx.teamsById.get(conv.teamId)?.trim() ?? "") : ""
  if (teamName.length > 0 && projectName.length > 0) {
    return teamName === projectName ? projectName : `${teamName} / ${projectName}`
  }
  if (projectName.length > 0) return projectName
  if (teamName.length > 0) return teamName
  const ws = meaningfulWorkspaceName(conv.workspace, conv.id)
  if (ws.length > 0) return ws
  const activeOrg = ctx.activeTeamName?.trim() ?? ""
  return activeOrg.length > 0 ? activeOrg : "Personal"
}

export const formatSessionMeta = (
  conv: Pick<
    ConversationSummary,
    "id" | "teamId" | "projectId" | "workspace" | "sourceDevice" | "updatedAtMs"
  >,
  ctx: SessionMetaContext
): string => {
  const parts: Array<string> = []
  const age = formatSidebarRelativeAge(conv.updatedAtMs)
  if (age.length > 0) parts.push(age)
  const contextLabel = formatSessionContextLabel(conv, ctx)
  if (contextLabel.length > 0) parts.push(contextLabel)
  if (conv.sourceDevice.trim().length > 0 && conv.sourceDevice !== "web") {
    parts.push(conv.sourceDevice)
  }
  return parts.length > 0 ? parts.join(" · ") : "Personal"
}

export interface BuildWorkspaceSidebarThreadsOptions<Msg> {
  readonly conversations: ReadonlyArray<TriageConversationSummary>
  readonly projects: ReadonlyArray<{ readonly id: string; readonly name: string }>
  readonly nowMs: number
  readonly activeSessionId?: string | undefined
  readonly activeSessionRunning?: boolean | undefined
  readonly activeTeamId?: string | null | undefined
  readonly activeSessionTitle?: string | undefined
  readonly activeSessionHasMessages?: boolean | undefined
  readonly activeSessionTeamId?: string | null | undefined
  readonly activeConversationArchived?: boolean | undefined
  readonly activeProjectId?: string | null | undefined
  readonly teamContextResolved?: boolean | undefined
  readonly onSelect: (id: string) => Msg
  readonly onTogglePin: (id: string, pinned: boolean) => Msg
  readonly onToggleSnooze: (id: string, snoozed: boolean) => Msg
  readonly onToggleSettle: (id: string, settled: boolean) => Msg
  readonly onQuickApproveThread?: ((id: string, idempotencyToken: string) => Msg) | undefined
  readonly onQuickRejectThread?: ((id: string, idempotencyToken: string) => Msg) | undefined
}

export const buildWorkspaceSidebarThreads = <Msg>(
  opts: BuildWorkspaceSidebarThreadsOptions<Msg>
): Array<LiveInboxThreadItem<Msg>> => {
  if (opts.teamContextResolved === false) {
    return []
  }
  const activeId = opts.activeSessionId ?? ""
  const enforceTeamFilter = opts.activeTeamId !== undefined
  const matchesActiveTeam = (convTeamId: string | null | undefined): boolean =>
    !enforceTeamFilter || (convTeamId?.trim() || null) === (opts.activeTeamId ?? null)

  const filteredConvs = filterSidebarConversations(opts.conversations, {
    ...(activeId.length > 0 ? { activeId } : {})
  }).filter(
    (conv) =>
      isNonEmptyConversation(conv) &&
      conv.isSideChat !== true &&
      matchesActiveTeam(conv.teamId)
  )

  const activeMatchesTeam =
    opts.activeSessionTeamId === undefined
      ? true
      : matchesActiveTeam(opts.activeSessionTeamId)

  const withOptimisticActive: ReadonlyArray<TriageConversationSummary> =
    activeId.length > 0 &&
    activeMatchesTeam &&
    opts.activeSessionHasMessages === true &&
    opts.activeConversationArchived !== true &&
    !filteredConvs.some((c) => c.id === activeId)
      ? [
          {
            id: activeId,
            account: "",
            revision: 0,
            title: (opts.activeSessionTitle ?? "").trim() || "New Session",
            sourceDevice: "web",
            workspace: "",
            pinned: false,
            archived: false,
            lastEventId: 1,
            running: opts.activeSessionRunning === true,
            createdAtMs: opts.nowMs,
            updatedAtMs: opts.nowMs,
            ...(opts.activeTeamId ? { teamId: opts.activeTeamId } : {}),
            ...(opts.activeProjectId ? { projectId: opts.activeProjectId } : {})
          },
          ...filteredConvs
        ]
      : filteredConvs

  const projectNameById = new Map(opts.projects.map((p) => [p.id, p.name] as const))
  return withOptimisticActive.map((conv) => {
    const isCurrent = activeId.length > 0 && conv.id === activeId
    const isSnoozed = conv.snoozedUntilMs !== undefined && conv.snoozedUntilMs > opts.nowMs
    const isSettled = conv.settledAtMs !== undefined
    const shelf = conv.pinned
      ? ("pinned" as const)
      : isSettled
        ? ("settled" as const)
        : isSnoozed
          ? ("snoozed" as const)
          : ("working" as const)
    const rawTriage = (conv.triageState ?? "").trim().toLowerCase()
    const hasBlockedQuestion =
      (conv.blockedQuestion !== undefined && conv.blockedQuestion.trim().length > 0) ||
      (conv.pendingApprovalId !== undefined &&
        conv.pendingApprovalId !== null &&
        conv.pendingApprovalId.trim().length > 0)
    const isWorking =
      isConversationRunning(conv, { nowMs: opts.nowMs }) ||
      (isCurrent && opts.activeSessionRunning === true) ||
      rawTriage === "working"
    const isNeedsInput =
      !isWorking &&
      (hasBlockedQuestion ||
        rawTriage === "waiting_on_user" ||
        rawTriage === "needs_input" ||
        rawTriage === "waiting")
    const summaryIndicatesReview =
      !isSettled &&
      !isSnoozed &&
      typeof conv.triageSummary === "string" &&
      /\bready[\s_-]+for[\s_-]+review\b/i.test(conv.triageSummary)
    const isReadyForReview =
      !isWorking &&
      !isNeedsInput &&
      (rawTriage === "ready_for_review" || rawTriage === "review" || summaryIndicatesReview)

    const status: InboxThreadStatus = isWorking
      ? "working"
      : isNeedsInput
        ? "waiting"
        : isReadyForReview
          ? "ready_for_review"
          : "idle"
    const triageBucket: TriageInboxBucket = isWorking
      ? "working"
      : isNeedsInput
        ? "needs_input"
        : isReadyForReview
          ? "ready_for_review"
          : "idle"
    const statusLabel = isNeedsInput
      ? TRIAGE_LABELS["waiting_on_user"]
      : isReadyForReview
        ? TRIAGE_LABELS["ready_for_review"]
        : undefined
    const approvalToken = `apr:${conv.id}:${conv.pendingApprovalId ?? conv.revision}`
    const allowQuickApproval = isNeedsInput || isReadyForReview
    const environmentKind =
      conv.executionTarget === "desktop" ? ("local" as const) : ("cloud" as const)
    const environment = environmentKind === "local" ? "Local" : "Cloud"
    const projectName = conv.projectId
      ? (projectNameById.get(conv.projectId) ?? "Personal")
      : "Personal"
    return {
      id: conv.id,
      title: conv.title || `Chat ${conv.id.slice(0, 8)}`,
      ...(activeId.length > 0 ? { current: isCurrent } : {}),
      unread: !isCurrent && conv.unread === true,
      status,
      triageBucket,
      ...(statusLabel !== undefined ? { statusLabel } : {}),
      shelf,
      timeAgo: formatSidebarRelativeAge(conv.updatedAtMs, opts.nowMs),
      projectName,
      environment,
      environmentKind,
      branch: conv.branchName ?? null,
      parentId: conv.parentSessionId ?? null,
      ...(allowQuickApproval ? { approvalToken } : {}),
      onSelect: opts.onSelect(conv.id),
      ...(allowQuickApproval && opts.onQuickApproveThread
        ? { onQuickApprove: opts.onQuickApproveThread(conv.id, approvalToken) }
        : {}),
      ...(allowQuickApproval && opts.onQuickRejectThread
        ? { onQuickReject: opts.onQuickRejectThread(conv.id, approvalToken) }
        : {}),
      onTogglePin: opts.onTogglePin(conv.id, conv.pinned),
      onToggleSnooze: opts.onToggleSnooze(conv.id, isSnoozed),
      onToggleSettle: opts.onToggleSettle(conv.id, isSettled),
      testId: `sidebar-conv-${conv.id}`
    }
  })
}
