import { Html } from "effect/ui/html"
import { formatAppVersionLabel } from "@openagentsinc/shared/app-update.ts"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import { partitionRecentChats } from "@openagentsinc/shared/workspace-flags.ts"
import { Icon } from "@openagentsinc/ui/icons"
import { Button, Input, MoreMenu } from "@openagentsinc/ui/primitives"
import {
  formatSidebarRelativeAge,
  Sidebar,
  SidebarAccountMenu,
  type SidebarProjectFolder,
  type SidebarThread,
  type SidebarThreadState,
  SidebarUpdateBanner
} from "@openagentsinc/ui/workbench"
import { APP_PERSONAL_TEAM_VALUE } from "../teamsProjectsState.ts"
import { type AppConversationItem, type AppModel } from "../schemas.ts"
import { formatAppConversationTitle } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import { readBakedBuildVersionLabel, readNativeInitVersionLabel } from "../bridge.ts"

export interface AppSidebarViewContext {
  readonly isLocalOnly: boolean
  /** The model in use runs on this machine and spends no credits. */
  readonly activeModelIsLocal: boolean
  readonly isBusy: boolean
  readonly accountLabel: string
  readonly accountEmail: string | null
  readonly accountInitials: string
}

/** The ring of a thread row: working, waiting on you, failed, or idle. */
export const appSidebarThreadState = (
  model: AppModel,
  conversationId: string,
  isBusy: boolean
): SidebarThreadState => {
  const current = conversationId === model.conversationId
  const background = model.backgroundThreads[conversationId]
  if (
    (current && isBusy) ||
    Boolean(background?.streaming || background?.submitting) ||
    model.jobs.some((job) => job.status === "running" && job.conversationId === conversationId)
  ) {
    return "working"
  }
  if (model.pendingQuestions.some((question) => question.conversationId === conversationId)) {
    return "waiting"
  }
  if (current && (model.messages[model.messages.length - 1]?.errorText ?? "").length > 0) {
    return "failed"
  }
  return current ? "current" : "idle"
}

/**
 * The desktop and phone adapter of the one sidebar: `+ New chat`, quiet search,
 * pinned chats, collapsible project folders, chronological recent chats, and
 * a single compact Account + USD credits footer row.
 */
export const renderAppSidebar = (
  h: Html.H<AppMsg>,
  model: AppModel,
  ctx: AppSidebarViewContext
) => {
  const { isLocalOnly, activeModelIsLocal, isBusy, accountLabel, accountEmail, accountInitials } = ctx
  const needle = model.sidebarSearchQuery.trim().toLowerCase()
  const showSearch = model.sidebarSearchOpen || model.sidebarSearchQuery.length > 0

  const filteredConversations =
    needle.length === 0
      ? model.conversations
      : model.conversations.filter(
          (conv) =>
            formatAppConversationTitle(conv).toLowerCase().includes(needle) ||
            conv.id.toLowerCase().includes(needle) ||
            conv.workspace.toLowerCase().includes(needle)
        )

  const nowMs = Date.now()
  const projectNameById = new Map(model.tp.projects.map((p) => [p.id, p.name] as const))
  const renderThread = (conv: AppConversationItem): SidebarThread<AppMsg> => {
    const title = formatAppConversationTitle(conv)
    const isRenaming = model.renamingConversationId === conv.id
    return {
      key: conv.id,
      title,
      state: appSidebarThreadState(model, conv.id, isBusy),
      current: conv.id === model.conversationId && model.activeView === "chat",
      timeAgo: formatSidebarRelativeAge(conv.updatedAtMs, nowMs),
      projectName: conv.projectId ? (projectNameById.get(conv.projectId) ?? null) : null,
      environment: conv.workspace && conv.workspace !== "default" ? conv.workspace : null,
      ...(conv.workspace && conv.workspace !== "default" ? { environmentKind: "local" as const } : {}),
      onTogglePin: AppMsg.ToggledPinConversation({ id: conv.id }),
      testId: `app-sidebar-conv-${conv.id}`,
      onSelect: AppMsg.SelectedConversation({ id: conv.id }),
      menu: MoreMenu(h, {
        key: `app-sidebar-row-menu-${conv.id}`,
        label: `Actions for ${title}`,
        align: "end",
        testId: `app-sidebar-row-menu-${conv.id}`,
        items: [
          {
            value: "pin",
            label: conv.pinned ? "Unpin" : "Pin",
            icon: "pin",
            testId: `app-sidebar-pin-${conv.id}`
          },
          {
            value: "rename",
            label: "Rename",
            icon: "pencil",
            testId: `app-sidebar-rename-${conv.id}`
          },
          {
            value: "archive",
            label: "Archive",
            icon: "archive",
            testId: `app-sidebar-archive-${conv.id}`
          }
        ],
        onPick: (value) =>
          value === "pin"
            ? AppMsg.ToggledPinConversation({ id: conv.id })
            : value === "rename"
              ? AppMsg.StartedRenameConversation({ id: conv.id, title })
              : value === "archive"
                ? AppMsg.ArchivedConversation({ id: conv.id })
                : undefined
      }),
      ...(isRenaming
        ? {
            below: h.div.class("oa-sidebar-rename-form").children(
              Input(h, {
                value: model.renameConversationDraft,
                placeholder: "Chat title",
                size: "xs",
                variant: "outline",
                ariaLabel: `Rename ${title}`,
                testId: `app-sidebar-rename-input-${conv.id}`,
                onInput: (value) => AppMsg.UpdatedRenameConversationDraft({ value })
              }),
              Button(h, {
                size: "xs",
                variant: "soft",
                color: "primary",
                attrs: { "data-testid": `app-sidebar-rename-save-${conv.id}` },
                onClick: AppMsg.SubmittedRenameConversation(),
                children: ["Save"]
              }),
              Button(h, {
                size: "xs",
                variant: "ghost",
                color: "secondary",
                attrs: { "data-testid": `app-sidebar-rename-cancel-${conv.id}` },
                onClick: AppMsg.CancelledRenameConversation(),
                children: ["Cancel"]
              })
            )
          }
        : {})
    }
  }

  const pinnedConvs = filteredConversations.filter((conv) => conv.pinned === true)
  const unpinnedConvs = filteredConversations.filter((conv) => conv.pinned !== true)

  const activeProjects = model.tp.projects.filter((project) => !project.archived)
  const activeProjectIdSet = new Set(activeProjects.map((project) => project.id))
  const expandedSet = new Set(model.expandedProjectIds)
  const folders: Array<SidebarProjectFolder<AppMsg>> = []
  for (const project of activeProjects) {
    const projConvs = unpinnedConvs.filter((conv) => conv.projectId === project.id)
    const nameMatches = needle.length > 0 && project.name.toLowerCase().includes(needle)
    if (needle.length > 0 && !nameMatches && projConvs.length === 0) {
      continue
    }
    const hasActiveConv = projConvs.some((conv) => conv.id === model.conversationId)
    const defaultExpanded = projConvs.length > 0 || model.tp.activeProjectId === project.id
    const toggled = expandedSet.has(project.id)
    const expanded =
      needle.length > 0 ||
      hasActiveConv ||
      (toggled ? !defaultExpanded : defaultExpanded)
    folders.push({
      id: project.id,
      name: project.name,
      expanded,
      active: model.tp.activeProjectId === project.id || hasActiveConv,
      threads: projConvs.map(renderThread),
      onToggle: AppMsg.ToggledProjectFolder({ projectId: project.id }),
      onNewChat: AppMsg.StartedNewProjectConversation({ projectId: project.id }),
      testId: `app-sidebar-folder-${project.id}`,
      newChatTestId: `app-sidebar-folder-new-${project.id}`
    })
  }

  const ungroupedConvs = unpinnedConvs.filter(
    (conv) => !(conv.projectId && activeProjectIdSet.has(conv.projectId))
  )
  const recent = partitionRecentChats(ungroupedConvs, {
    nowMs: Date.now(),
    olderRevealed: model.olderConversationsRevealed,
    activeId: model.conversationId,
    bypassCutoff: needle.length > 0
  })

  const activeTeams = model.tp.teams.filter((team) => team.status !== "archived")
  const creditsAmount = isLocalOnly
    ? "$0.00"
    : model.credits.loaded
      ? formatUsdCredits(Math.max(0, model.credits.balanceUsdMicros))
      : activeModelIsLocal
        ? "$0.00"
        : null
  const appVersionLabel =
    model.appVersion ??
    (model.updateState !== null
      ? formatAppVersionLabel({
          version: model.updateState.currentVersion,
          channel: model.updateState.channel,
          commit: model.updateState.currentCommit
        })
      : null) ??
    readNativeInitVersionLabel() ??
    readBakedBuildVersionLabel()

  return Sidebar(h, {
    key: "app-sidebar",
    label: "Threads",
    testId: "app-sidebar",
    footerTestId: "app-sidebar-account",
    onNew: AppMsg.StartedNewConversation(),
    newTestId: "app-new-chat",
    nav: [
      {
        key: "swarm",
        label: "Swarm",
        icon: "globe",
        current: model.activeView === "swarm",
        onSelect: AppMsg.SwarmOpenedView({}),
        testId: "app-sidebar-swarm"
      },
      {
        key: "mesh",
        label: "Mesh",
        icon: "rings",
        current: model.activeView === "mesh",
        onSelect: AppMsg.MeshOpenedView(),
        testId: "app-sidebar-mesh"
      }
    ],
    searchToggle: {
      open: showSearch,
      onToggle: AppMsg.ToggledSidebarSearch(),
      label: "Search chats",
      testId: "app-sidebar-search-toggle"
    },
    top: showSearch
      ? Input(h, {
          value: model.sidebarSearchQuery,
          placeholder: "Search chats",
          size: "xs",
          variant: "outline",
          clearable: true,
          startAdornment: Icon(h, { name: "search", size: 14 }),
          ariaLabel: "Search chats",
          testId: "app-sidebar-search",
          onInput: (value) => AppMsg.UpdatedSidebarSearch({ value }),
          onClear: AppMsg.UpdatedSidebarSearch({ value: "" })
        })
      : undefined,
    loading: model.conversationsLoading && model.conversations.length === 0 && folders.length === 0,
    emptyLabel: needle.length > 0 ? "No matches" : "No threads",
    pinnedThreads: pinnedConvs.map(renderThread),
    folders,
    threads: recent.visible.map(renderThread),
    ...(recent.remainingOlder > 0
      ? { more: { onSelect: AppMsg.ClickedLoadMoreConversations(), testId: "app-load-more-btn" } }
      : {}),
    notice:
      model.updateState !== null
        ? SidebarUpdateBanner(h, {
            status: model.updateState.status,
            channel: model.updateState.channel,
            latestVersion: model.updateState.latestVersion,
            latestCommit: model.updateState.latestCommit,
            detail: model.updateState.detail,
            summary: model.updateState.summary,
            canAutoApply: model.updateState.canAutoApply,
            autoApplyMode: model.updateState.autoApplyMode,
            variant: "sidebar",
            testId: "app-update-banner",
            actionTestId: "app-update-apply",
            retryTestId: "app-update-retry",
            onApply: AppMsg.RequestedApplyUpdate() as AppMsg,
            onRetry: (model.updateState.canAutoApply
              ? AppMsg.RequestedApplyUpdate()
              : AppMsg.RequestedCheckForUpdate()) as AppMsg
          })
        : undefined,
    profile: SidebarAccountMenu(h, {
      key: "app-sidebar-account-menu",
      props: {
        userLabel: accountLabel,
        userEmail: accountEmail,
        initials: accountInitials,
        creditsBadge: creditsAmount,
        creditsTestId: "app-sidebar-credits-amount",
        appVersion: appVersionLabel,
        updateAvailable: model.updateState?.status === "available",
        authAction: isLocalOnly ? "sign-in" : "sign-out",
        ...(isLocalOnly || activeTeams.length === 0
          ? {}
          : {
              workspaces: activeTeams.map((team) => ({ id: team.id, label: team.name })),
              activeWorkspaceId: model.tp.activeTeamId
            }),
        testId: "app-account-menu-trigger"
      },
      onEmit: {
        Picked: ({ action }) => {
          if (action === "sign-out") return AppMsg.RequestedLogout()
          if (action === "sign-in") return AppMsg.RequestedSignInFromLocalOnly()
          if (action === "billing" || action === "credits") return AppMsg.RequestedOpenCredits()
          if (action === "privacy") return AppMsg.OpenedRecoveryModal()
          if (action === "settings") return AppMsg.RequestedOpenSettings()
          if (action === "version") {
            return model.updateState?.status === "available"
              ? AppMsg.RequestedApplyUpdate()
              : AppMsg.RequestedCheckForUpdate()
          }
          return undefined
        },
        PickedWorkspace: ({ workspaceId }) =>
          AppMsg.TpPickedTeamContext({ value: workspaceId ?? APP_PERSONAL_TEAM_VALUE })
      }
    })
  })
}
