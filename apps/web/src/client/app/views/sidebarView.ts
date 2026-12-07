import { Html } from "effect/ui/html"
import { formatAppVersionLabel } from "@openagentsinc/shared/app-update.ts"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import { partitionRecentChats } from "@openagentsinc/shared/workspace-flags.ts"
import {
  Sidebar,
  SidebarAccountMenu,
  type SidebarNavItem,
  type SidebarThreadState,
  SidebarUpdateBanner
} from "@openagentsinc/ui/workbench"
import { APP_PERSONAL_TEAM_VALUE } from "../../components/AppTeamsProjects.ts"
import { type AppModel } from "../schemas.ts"
import { formatAppConversationTitle } from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import { readBakedBuildVersionLabel, readNativeInitVersionLabel } from "../bridge.ts"
import { isAppSwarmDestinationVisible } from "./navTreeView.ts"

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
 * The desktop and phone adapter of the one sidebar: it maps the app model to
 * the kit `Sidebar` (docs/design/DESIGN-SYSTEM.md §5.1).
 */
export const renderAppSidebar = (
  h: Html.H<AppMsg>,
  model: AppModel,
  ctx: AppSidebarViewContext
) => {
  const { isLocalOnly, activeModelIsLocal, isBusy, accountLabel, accountEmail, accountInitials } = ctx
  const recent = partitionRecentChats(model.conversations, {
    nowMs: Date.now(),
    olderRevealed: model.olderConversationsRevealed,
    activeId: model.conversationId
  })
  const nav: ReadonlyArray<SidebarNavItem<AppMsg>> = [
    ...(isLocalOnly
      ? []
      : [
          {
            key: "projects",
            label: "Projects",
            icon: "layers" as const,
            current: model.activeView === "projects" || model.activeView === "project",
            testId: "app-sidebar-projects-btn",
            onSelect: AppMsg.TpOpenedProjects()
          },
          {
            key: "environments",
            label: "Environments",
            icon: "git-branch" as const,
            current: model.activeView === "environments",
            testId: "app-sidebar-environments-btn",
            onSelect: AppMsg.EnvOpenedEnvironments()
          }
        ]),
    ...(isAppSwarmDestinationVisible(model)
      ? [
          {
            key: "swarm",
            label: "Swarm",
            icon: "globe" as const,
            current: model.activeView === "swarm",
            testId: "app-sidebar-swarm-btn",
            onSelect: AppMsg.SwarmOpenedView({})
          }
        ]
      : [])
  ]
  const canClaim =
    !isLocalOnly &&
    model.credits.loaded &&
    model.credits.balanceUsdMicros <= 0 &&
    !model.credits.starterClaimed &&
    !model.credits.starterCapReached
  const activeTeams = model.tp.teams.filter((team) => team.status !== "archived")

  return Sidebar(h, {
    key: "app-sidebar",
    label: "Threads",
    testId: "app-sidebar",
    footerTestId: "app-sidebar-account",
    onNew: AppMsg.StartedNewConversation(),
    newTestId: "app-new-chat",
    onCollapse: AppMsg.ToggledSidebar(),
    collapseTestId: "app-sidebar-toggle",
    nav,
    loading: model.conversationsLoading && model.conversations.length === 0,
    threads: recent.visible.map((conv) => ({
      key: conv.id,
      title: formatAppConversationTitle(conv),
      state: appSidebarThreadState(model, conv.id, isBusy),
      current: conv.id === model.conversationId && model.activeView === "chat",
      testId: `app-sidebar-conv-${conv.id}`,
      onSelect: AppMsg.SelectedConversation({ id: conv.id })
    })),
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
        appVersion:
          model.appVersion ??
          (model.updateState !== null
            ? formatAppVersionLabel({
                version: model.updateState.currentVersion,
                channel: model.updateState.channel,
                commit: model.updateState.currentCommit
              })
            : null) ??
          readNativeInitVersionLabel() ??
          readBakedBuildVersionLabel(),
        showSettings: true,
        showCredits: !isLocalOnly && model.credits.loaded,
        showEnvironments: !isLocalOnly,
        envCount: model.env.environments.length,
        showTeams: !isLocalOnly,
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
          if (action === "credits") return AppMsg.CreditsClickedOpenClaim()
          if (action === "settings") return AppMsg.RequestedOpenSettings()
          if (action === "environments") return AppMsg.EnvOpenedEnvironments()
          if (action === "teams") return AppMsg.TpOpenedTeams()
          return undefined
        },
        PickedWorkspace: ({ workspaceId }) =>
          AppMsg.TpPickedTeamContext({ value: workspaceId ?? APP_PERSONAL_TEAM_VALUE })
      }
    }),
    settings: {
      onSelect: AppMsg.RequestedOpenSettings(),
      current: model.activeView === "settings",
      testId: "app-sidebar-settings"
    },
    ...(isLocalOnly
      ? { credits: { amount: "$0.00", testId: "app-sidebar-credits", amountTestId: "app-sidebar-credits-amount" } }
      : model.credits.loaded || activeModelIsLocal
        ? {
            credits: {
              amount: model.credits.loaded
                ? formatUsdCredits(Math.max(0, model.credits.balanceUsdMicros))
                : "$0.00",
              onSelect: AppMsg.CreditsClickedOpenClaim(),
              testId: canClaim ? "app-sidebar-claim-btn" : "app-sidebar-credits",
              amountTestId: "app-sidebar-credits-amount"
            }
          }
        : {})
  })
}
