import type { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import { isConversationRunning, isNonEmptyConversation } from "@openagentsinc/shared/turn-recovery.ts"
import { filterSidebarConversations } from "@openagentsinc/shared/workspace-flags.ts"
import {
  formatSidebarRelativeAge,
  meaningfulWorkspaceName,
  type LiveInboxThreadItem
} from "@openagentsinc/ui/workbench"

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
  readonly conversations: ReadonlyArray<ConversationSummary>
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

  const withOptimisticActive: ReadonlyArray<ConversationSummary> =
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
    const isWorking =
      isConversationRunning(conv, { nowMs: opts.nowMs }) ||
      (isCurrent && opts.activeSessionRunning === true)
    const status = isWorking
      ? ("working" as const)
      : conv.blockedQuestion !== undefined && conv.blockedQuestion.length > 0
        ? ("waiting" as const)
        : ("idle" as const)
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
      shelf,
      timeAgo: formatSidebarRelativeAge(conv.updatedAtMs, opts.nowMs),
      projectName,
      environment,
      environmentKind,
      branch: conv.branchName ?? null,
      parentId: conv.parentSessionId ?? null,
      onSelect: opts.onSelect(conv.id),
      onTogglePin: opts.onTogglePin(conv.id, conv.pinned),
      onToggleSnooze: opts.onToggleSnooze(conv.id, isSnoozed),
      onToggleSettle: opts.onToggleSettle(conv.id, isSettled),
      testId: `sidebar-conv-${conv.id}`
    }
  })
}
