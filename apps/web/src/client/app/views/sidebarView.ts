import { Html } from "effect/ui/html"
import { formatAppVersionLabel } from "@openagentsinc/shared/app-update.ts"
import { formatUsdCredits, STARTER_CREDIT_DOLLARS } from "@openagentsinc/shared/credits.ts"
import { partitionRecentChats } from "@openagentsinc/shared/workspace-flags.ts"
import { Button, EmptyMessage } from "@openagentsinc/ui/primitives"
import {
  SidebarAccountMenu,
  SidebarGroup,
  SidebarIconButton,
  SidebarLoadingRow,
  SidebarLoadMoreButton,
  SidebarPrimaryAction,
  SidebarRecentEmptyNotice,
  SidebarSessionRow,
  SidebarShell,
  SidebarTeamContextHeader,
  SidebarUpdateBanner
} from "@openagentsinc/ui/workbench"
import { APP_PERSONAL_TEAM_VALUE } from "../../components/AppTeamsProjects.ts"
import { isMobileHost } from "../../services/MobileBridge.ts"
import { type AppModel } from "../schemas.ts"
import {
  formatAppConversationMeta,
  formatAppConversationTitle,
  formatLocalSpeed
} from "../helpers.ts"
import { AppMsg } from "../msg.ts"
import {
  isElectronLocalModelHost,
  readBakedBuildVersionLabel,
  readNativeInitVersionLabel
} from "../bridge.ts"
import {
  formatRemoteSwarmSidebarBadge,
  hasActiveHostSwarmActivity,
  selectSwarmMonitorHosts
} from "./swarmReadOnlyView.ts"

export interface AppSidebarViewContext {
  readonly isLocalOnly: boolean
  readonly activeModelIsLocal: boolean
  readonly isBusy: boolean
  readonly accountLabel: string
  readonly accountEmail: string | null
  readonly accountInitials: string
  readonly sidebarCreditsBadge: string | null
}

export const renderAppSidebar = (
  h: Html.H<AppMsg>,
  model: AppModel,
  ctx: AppSidebarViewContext
) => {
  const {
    isLocalOnly,
    activeModelIsLocal,
    isBusy,
    accountLabel,
    accountEmail,
    accountInitials,
    sidebarCreditsBadge
  } = ctx
  const activeTeams = model.tp.teams.filter((t) => t.status !== "archived")
  const teamSwitcherItems = [
    { value: APP_PERSONAL_TEAM_VALUE, label: "Personal" },
    ...activeTeams.map((t) => ({ value: t.id, label: t.name }))
  ]
  const activeProjectsCount = model.tp.projects.filter((p) => !p.archived).length

  return SidebarShell(h, {
    key: "app-sidebar",
    ariaLabel: "Chats",
    testId: "app-sidebar",
    footerTestId: "app-sidebar-account",
    header: [
      SidebarTeamContextHeader(h, {
        mode: isLocalOnly ? "local" : "switcher",
        localBadgeTestId: "app-sidebar-local-mode-badge",
        switcherKey: "app-team-switcher",
        switcherValue: model.tp.activeTeamId ?? APP_PERSONAL_TEAM_VALUE,
        switcherItems: teamSwitcherItems,
        switcherTestId: "app-team-switcher",
        onPickTeam: (value) => AppMsg.TpPickedTeamContext({ value })
      }),
      h.ul
        .attrs({ "data-slot": "sidebar-menu", "data-density": "primary" })
        .children(
          SidebarPrimaryAction(h, {
            icon: "square-pen",
            label: "New chat",
            shortcut: "⌃N",
            active: model.activeView === "chat" && model.conversationId.length === 0,
            testId: "app-new-chat",
            onClick: AppMsg.StartedNewConversation()
          }),
          !isLocalOnly
            ? SidebarPrimaryAction(h, {
                icon: "briefcase",
                label: "Projects",
                active: model.activeView === "projects" || model.activeView === "project",
                trailing:
                  activeProjectsCount > 0
                    ? h.span
                        .class("oa-text-12 font-mono text-tertiary")
                        .children(String(activeProjectsCount))
                    : undefined,
                testId: "app-sidebar-projects-btn",
                onClick: AppMsg.TpOpenedProjects()
              })
            : null,
          !isLocalOnly
            ? (() => {
                const envCount = model.env.environments.length
                return SidebarPrimaryAction(h, {
                  icon: "git-branch",
                  label: "Environments",
                  active: model.activeView === "environments",
                  trailing:
                    envCount > 0
                      ? h.span
                          .class("oa-text-12 font-mono text-tertiary")
                          .children(String(envCount))
                      : undefined,
                  testId: "app-sidebar-environments-btn",
                  onClick: AppMsg.EnvOpenedEnvironments()
                })
              })()
            : null,
          isElectronLocalModelHost()
            ? (() => {
                const sw = model.localModel?.swarmSeeding
                const activeTransfers =
                  (sw?.torrents ?? []).filter(
                    (t) => t.state === "downloading" || t.state === "verifying"
                  ).length + (model.localModel?.download.active ? 1 : 0)
                const swarmCount = sw?.activeTorrents ?? 0
                const liveBps = (sw?.downloadBytesPerSec ?? 0) + (sw?.uploadBytesPerSec ?? 0)
                const badgeText =
                  liveBps > 0
                    ? formatLocalSpeed(liveBps)
                    : activeTransfers > 0
                      ? `${activeTransfers} dl`
                      : swarmCount > 0
                        ? String(swarmCount)
                        : null
                return SidebarPrimaryAction(h, {
                  icon: "globe",
                  label: "Swarm",
                  active: model.activeView === "swarm",
                  trailing:
                    badgeText !== null
                      ? h.span
                          .class("oa-text-12 font-mono text-tertiary")
                          .attrs({ "data-testid": "app-sidebar-swarm-badge" })
                          .children(badgeText)
                      : undefined,
                  testId: "app-sidebar-swarm-btn",
                  onClick: AppMsg.SwarmOpenedView({})
                })
              })()
            : !isLocalOnly
              ? (() => {
                  const remoteSwarmHosts = selectSwarmMonitorHosts(model.env.hosts)
                  const showRemoteSwarm = isMobileHost()
                    ? remoteSwarmHosts.length > 0
                    : hasActiveHostSwarmActivity(remoteSwarmHosts)
                  if (!showRemoteSwarm) return null
                  const badgeText = formatRemoteSwarmSidebarBadge(remoteSwarmHosts)
                  return SidebarPrimaryAction(h, {
                    icon: "globe",
                    label: "Swarm",
                    active: model.activeView === "swarm",
                    trailing:
                      badgeText !== null
                        ? h.span
                            .class("oa-text-12 font-mono text-tertiary")
                            .attrs({ "data-testid": "app-sidebar-swarm-badge" })
                            .children(badgeText)
                        : undefined,
                    testId: "app-sidebar-swarm-btn",
                    onClick: AppMsg.SwarmOpenedView({})
                  })
                })()
              : null
        )
    ],
    content: [
      (() => {
        const activeProjects = model.tp.projects
          .filter((p) => !p.archived)
          .slice()
          .sort((a, b) => {
            if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
            return b.updatedAtMs - a.updatedAtMs
          })
        if (activeProjects.length === 0) return null
        return SidebarGroup(h, {
          key: "group-app-projects",
          label: "Projects",
          count: activeProjects.length,
          collapsed: model.tp.projectsCollapsed,
          onToggle: AppMsg.TpToggledProjectsGroup(),
          actions: [
            SidebarIconButton(h, {
              icon: "plus",
              size: "xs",
              label: "New project",
              title: "New project",
              testId: "app-sidebar-new-project-btn",
              onClick: AppMsg.TpStartedNewProject()
            })
          ],
          children: activeProjects.map((project) =>
            SidebarSessionRow(h, {
              key: `app-proj-${project.id}`,
              title: project.name,
              meta:
                project.repos.length > 0
                  ? `${project.repos.length} repo${project.repos.length === 1 ? "" : "s"}`
                  : project.visibility,
              active:
                model.activeView === "project" && model.tp.activeProjectId === project.id,
              state: "idle",
              testId: `app-sidebar-project-${project.id}`,
              onSelect: AppMsg.TpOpenedProject({ projectId: project.id })
            })
          )
        })
      })(),
      model.conversationsLoading && model.conversations.length === 0
        ? SidebarLoadingRow(h, {
            spinnerLabel: "Loading chats",
            text: "Loading chats…",
            testId: "app-sidebar-loading"
          })
        : model.conversations.length === 0
          ? h.div.class("px-1 py-4").children(
              EmptyMessage(h, {
                icon: "inbox",
                title: "No chats yet",
                description: "Send a message to start a chat."
              })
            )
          : (() => {
              const recentPart = partitionRecentChats(model.conversations, {
                nowMs: Date.now(),
                olderRevealed: model.olderConversationsRevealed,
                activeId: model.conversationId
              })
              return SidebarGroup(h, {
                key: "group-recent",
                label: "Recent",
                count: recentPart.visible.length,
                collapsed: model.recentCollapsed,
                onToggle: AppMsg.ToggledRecentGroup(),
                children: [
                  ...(recentPart.visible.length === 0 && recentPart.remainingOlder > 0
                    ? [SidebarRecentEmptyNotice(h, { key: "app-recent-empty-12h" })]
                    : recentPart.visible.map((conv) =>
                        SidebarSessionRow(h, {
                          key: conv.id,
                          title: formatAppConversationTitle(conv),
                          meta: formatAppConversationMeta(conv),
                          active: conv.id === model.conversationId,
                          state:
                            (conv.id === model.conversationId && isBusy) ||
                            Boolean(
                              model.backgroundThreads[conv.id]?.streaming ||
                                model.backgroundThreads[conv.id]?.submitting
                            ) ||
                            model.jobs.some(
                              (j) => j.status === "running" && j.conversationId === conv.id
                            )
                              ? "running"
                              : "idle",
                          testId: `app-sidebar-conv-${conv.id}`,
                          onSelect: AppMsg.SelectedConversation({ id: conv.id })
                        })
                      )),
                  ...(recentPart.remainingOlder > 0
                    ? [
                        SidebarLoadMoreButton(h, {
                          key: "app-load-more-older",
                          remainingOlder: recentPart.remainingOlder,
                          nextLoadCount: recentPart.nextLoadCount,
                          testId: "app-load-more-btn",
                          onClick: AppMsg.ClickedLoadMoreConversations()
                        })
                      ]
                    : [])
                ]
              })
            })()
    ],
    preFooter:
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
        : null,
    footer: [
      activeModelIsLocal || isLocalOnly
        ? h.div
            .attrs({
              "data-slot": "sidebar-credits",
              "data-testid": "app-sidebar-credits"
            })
            .class("flex items-center justify-between gap-2 pb-1")
            .children(
              h.div
                .class(
                  "flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md border border-subtle px-2.5 py-1.5 text-xs"
                )
                .children(
                  h.span.class("text-tertiary").children("Inference"),
                  h.span
                    .class("font-mono font-medium text-primary tabular-nums")
                    .attrs({ "data-testid": "app-sidebar-credits-amount" })
                    .children(sidebarCreditsBadge ?? "$0.00 (Local)")
                )
            )
        : model.credits.loaded
          ? h.div
              .attrs({
                "data-slot": "sidebar-credits",
                "data-testid": "app-sidebar-credits"
              })
              .class("flex items-center justify-between gap-2 pb-1")
              .children(
                model.credits.balanceUsdMicros > 0
                  ? h.div
                      .class(
                        "flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md border border-subtle px-2.5 py-1.5 text-xs"
                      )
                      .children(
                        h.span.class("text-tertiary").children("Credits"),
                        h.span
                          .class("font-mono font-medium text-primary tabular-nums")
                          .attrs({ "data-testid": "app-sidebar-credits-amount" })
                          .children(formatUsdCredits(model.credits.balanceUsdMicros))
                      )
                  : !model.credits.starterClaimed && !model.credits.starterCapReached
                    ? Button(h, {
                        size: "xs",
                        variant: "solid",
                        color: "primary",
                        block: true,
                        attrs: { "data-testid": "app-sidebar-claim-btn" },
                        onClick: AppMsg.CreditsClickedOpenClaim() as AppMsg,
                        children: `Claim $${STARTER_CREDIT_DOLLARS} of credits`
                      })
                    : h.div
                        .class(
                          "flex min-w-0 flex-1 items-center justify-between gap-2 rounded-md border border-subtle px-2.5 py-1.5 text-xs"
                        )
                        .children(
                          h.span.class("text-tertiary").children("Credits"),
                          h.span
                            .class("font-mono text-secondary tabular-nums")
                            .attrs({ "data-testid": "app-sidebar-credits-amount" })
                            .children("$0.00")
                        )
              )
          : null,
      SidebarAccountMenu(h, {
        key: "app-sidebar-account-menu",
        props: {
          userLabel: accountLabel,
          userEmail: accountEmail,
          initials: accountInitials,
          creditsBadge:
            activeModelIsLocal || isLocalOnly || model.credits.loaded ? null : sidebarCreditsBadge,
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
          PickedWorkspace: () => undefined
        }
      })
    ]
  })
}
