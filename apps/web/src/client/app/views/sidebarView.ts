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
import { BARE_PERSONAL_TEAM_VALUE } from "../../components/BareTeamsProjects.ts"
import { type BareModel } from "../schemas.ts"
import {
  formatBareConversationMeta,
  formatBareConversationTitle
} from "../helpers.ts"
import { BareMsg } from "../msg.ts"
import {
  readBakedBuildVersionLabel,
  readNativeInitVersionLabel
} from "../bridge.ts"

export interface BareSidebarViewContext {
  readonly isLocalOnly: boolean
  readonly activeModelIsLocal: boolean
  readonly isBusy: boolean
  readonly accountLabel: string
  readonly accountEmail: string | null
  readonly accountInitials: string
  readonly sidebarCreditsBadge: string | null
}

export const renderBareSidebar = (
  h: Html.H<BareMsg>,
  model: BareModel,
  ctx: BareSidebarViewContext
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
    { value: BARE_PERSONAL_TEAM_VALUE, label: "Personal" },
    ...activeTeams.map((t) => ({ value: t.id, label: t.name }))
  ]
  const activeProjectsCount = model.tp.projects.filter((p) => !p.archived).length

  return SidebarShell(h, {
    key: "bare-sidebar",
    ariaLabel: "Chats",
    testId: "bare-sidebar",
    footerTestId: "bare-sidebar-account",
    header: [
      SidebarTeamContextHeader(h, {
        mode: isLocalOnly ? "local" : "switcher",
        localBadgeTestId: "bare-sidebar-local-mode-badge",
        switcherKey: "bare-team-switcher",
        switcherValue: model.tp.activeTeamId ?? BARE_PERSONAL_TEAM_VALUE,
        switcherItems: teamSwitcherItems,
        switcherTestId: "bare-team-switcher",
        onPickTeam: (value) => BareMsg.TpPickedTeamContext({ value })
      }),
      h.ul
        .attrs({ "data-slot": "sidebar-menu", "data-density": "primary" })
        .children(
          SidebarPrimaryAction(h, {
            icon: "square-pen",
            label: "New chat",
            shortcut: "⌃N",
            active: model.activeView === "chat" && model.conversationId.length === 0,
            testId: "bare-new-chat",
            onClick: BareMsg.StartedNewConversation()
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
                testId: "bare-sidebar-projects-btn",
                onClick: BareMsg.TpOpenedProjects()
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
                  testId: "bare-sidebar-environments-btn",
                  onClick: BareMsg.EnvOpenedEnvironments()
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
          key: "group-bare-projects",
          label: "Projects",
          count: activeProjects.length,
          collapsed: model.tp.projectsCollapsed,
          onToggle: BareMsg.TpToggledProjectsGroup(),
          actions: [
            SidebarIconButton(h, {
              icon: "plus",
              size: "xs",
              label: "New project",
              title: "New project",
              testId: "bare-sidebar-new-project-btn",
              onClick: BareMsg.TpStartedNewProject()
            })
          ],
          children: activeProjects.map((project) =>
            SidebarSessionRow(h, {
              key: `bare-proj-${project.id}`,
              title: project.name,
              meta:
                project.repos.length > 0
                  ? `${project.repos.length} repo${project.repos.length === 1 ? "" : "s"}`
                  : project.visibility,
              active:
                model.activeView === "project" && model.tp.activeProjectId === project.id,
              state: "idle",
              testId: `bare-sidebar-project-${project.id}`,
              onSelect: BareMsg.TpOpenedProject({ projectId: project.id })
            })
          )
        })
      })(),
      model.conversationsLoading && model.conversations.length === 0
        ? SidebarLoadingRow(h, {
            spinnerLabel: "Loading chats",
            text: "Loading chats…",
            testId: "bare-sidebar-loading"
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
                onToggle: BareMsg.ToggledRecentGroup(),
                children: [
                  ...(recentPart.visible.length === 0 && recentPart.remainingOlder > 0
                    ? [SidebarRecentEmptyNotice(h, { key: "bare-recent-empty-12h" })]
                    : recentPart.visible.map((conv) =>
                        SidebarSessionRow(h, {
                          key: conv.id,
                          title: formatBareConversationTitle(conv),
                          meta: formatBareConversationMeta(conv),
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
                          testId: `bare-sidebar-conv-${conv.id}`,
                          onSelect: BareMsg.SelectedConversation({ id: conv.id })
                        })
                      )),
                  ...(recentPart.remainingOlder > 0
                    ? [
                        SidebarLoadMoreButton(h, {
                          key: "bare-load-more-older",
                          remainingOlder: recentPart.remainingOlder,
                          nextLoadCount: recentPart.nextLoadCount,
                          testId: "bare-load-more-btn",
                          onClick: BareMsg.ClickedLoadMoreConversations()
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
            testId: "bare-update-banner",
            actionTestId: "bare-update-apply",
            retryTestId: "bare-update-retry",
            onApply: BareMsg.RequestedApplyUpdate() as BareMsg,
            onRetry: (model.updateState.canAutoApply
              ? BareMsg.RequestedApplyUpdate()
              : BareMsg.RequestedCheckForUpdate()) as BareMsg
          })
        : null,
    footer: [
      activeModelIsLocal || isLocalOnly
        ? h.div
            .attrs({
              "data-slot": "sidebar-credits",
              "data-testid": "bare-sidebar-credits"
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
                    .attrs({ "data-testid": "bare-sidebar-credits-amount" })
                    .children(sidebarCreditsBadge ?? "$0.00 (Local)")
                )
            )
        : model.credits.loaded
          ? h.div
              .attrs({
                "data-slot": "sidebar-credits",
                "data-testid": "bare-sidebar-credits"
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
                          .attrs({ "data-testid": "bare-sidebar-credits-amount" })
                          .children(formatUsdCredits(model.credits.balanceUsdMicros))
                      )
                  : !model.credits.starterClaimed && !model.credits.starterCapReached
                    ? Button(h, {
                        size: "xs",
                        variant: "solid",
                        color: "primary",
                        block: true,
                        attrs: { "data-testid": "bare-sidebar-claim-btn" },
                        onClick: BareMsg.CreditsClickedOpenClaim() as BareMsg,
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
                            .attrs({ "data-testid": "bare-sidebar-credits-amount" })
                            .children("$0.00")
                        )
              )
          : null,
      SidebarAccountMenu(h, {
        key: "bare-sidebar-account-menu",
        props: {
          userLabel: accountLabel,
          userEmail: accountEmail,
          initials: accountInitials,
          creditsBadge: sidebarCreditsBadge,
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
          testId: "bare-account-menu-trigger"
        },
        onEmit: {
          Picked: ({ action }) => {
            if (action === "sign-out") return BareMsg.RequestedLogout()
            if (action === "sign-in") return BareMsg.RequestedSignInFromLocalOnly()
            if (action === "credits") return BareMsg.CreditsClickedOpenClaim()
            if (action === "settings") return BareMsg.RequestedOpenSettings()
            if (action === "environments") return BareMsg.EnvOpenedEnvironments()
            if (action === "teams") return BareMsg.TpOpenedTeams()
            return undefined
          }
        }
      })
    ]
  })
}
