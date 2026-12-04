import type { Html } from "effect/ui/html"
import type { AppUpdateState } from "@openagentsinc/shared/app-update.ts"
import { STARTER_CREDIT_DOLLARS } from "@openagentsinc/shared/credits.ts"
import type { UsageSummary } from "@openagentsinc/shared/usage.ts"
import { Icon } from "@openagentsinc/ui/icons"
import { Button } from "@openagentsinc/ui/primitives"
import {
  type AccountMenuAction,
  getAccountInitials,
  SidebarAccountMenu,
  SidebarFooterRow,
  SidebarUpdateBanner
} from "@openagentsinc/ui/workbench"

export interface RenderSidebarFooterOptions<Msg> {
  readonly webUpdate?: AppUpdateState | null | undefined
  readonly creditsMicros?: number | null | undefined
  readonly creditsLoaded?: boolean | undefined
  readonly usageSummary?: UsageSummary | null | undefined
  readonly starterClaimed?: boolean | undefined
  readonly starterCapReached?: boolean | undefined
  readonly signedIn?: boolean | undefined
  readonly workosEnabled?: boolean | undefined
  readonly authChecked?: boolean | undefined
  readonly userLabel?: string | undefined
  readonly userEmail?: string | null | undefined
  readonly theme?: "dark" | "light" | undefined
  readonly creditsBadge?: string | null | undefined
  readonly appVersion?: string | null | undefined
  readonly teamsProjectsUi: boolean
  readonly envCount?: number | undefined
  readonly isDesktop?: boolean | undefined
  readonly workspaces?: ReadonlyArray<{ readonly id: string; readonly label: string }> | undefined
  readonly activeWorkspaceId?: string | null | undefined
  readonly onReloadForWebUpdate: Msg
  readonly onOpenClaimCredits: Msg
  readonly onPickedAccountAction: (action: AccountMenuAction) => Msg
  readonly onPickedWorkspace?: ((workspaceId: string | null) => Msg) | undefined
  readonly onDesktopSignIn: Msg
}

export const renderSidebarFooter = <Msg>(
  h: Html.H<Msg>,
  opts: RenderSidebarFooterOptions<Msg>
) => {
  const creditsMicros =
    opts.creditsMicros !== undefined && opts.creditsMicros !== null
      ? Math.max(0, opts.creditsMicros)
      : Math.max(0, opts.usageSummary?.usdCreditsMicros ?? 0)
  const starterClaimed = opts.starterClaimed ?? opts.usageSummary?.starterClaimed ?? false
  const starterCapReached =
    opts.starterCapReached ?? opts.usageSummary?.starterCapReached ?? false
  const showClaimCta =
    opts.signedIn === true &&
    opts.creditsLoaded === true &&
    creditsMicros <= 0 &&
    !starterClaimed &&
    !starterCapReached
  const displayName = opts.userLabel || opts.userEmail || "Account"

  return [
    opts.webUpdate?.status === "available"
      ? SidebarUpdateBanner(h, {
          status: opts.webUpdate.status,
          channel: opts.webUpdate.channel,
          latestVersion: opts.webUpdate.latestVersion,
          latestCommit: opts.webUpdate.latestCommit,
          autoApplyMode: "reload",
          variant: "sidebar",
          testId: "web-update-banner",
          actionTestId: "web-update-reload",
          onApply: opts.onReloadForWebUpdate
        })
      : null,
    showClaimCta
      ? Button(h, {
          color: "primary",
          variant: "solid",
          size: "xs",
          block: true,
          className: "mb-1 justify-center font-medium",
          attrs: { "data-testid": "usage-strip-claim-btn" },
          onClick: opts.onOpenClaimCredits,
          children: `Claim $${STARTER_CREDIT_DOLLARS} of credits`
        })
      : null,
    opts.workosEnabled && opts.authChecked
      ? opts.signedIn
        ? SidebarAccountMenu(h, {
            key: "sidebar-account-menu",
            props: {
              userLabel: displayName,
              userEmail: opts.userEmail ?? null,
              initials: getAccountInitials(displayName),
              theme: opts.theme ?? "dark",
              creditsBadge: opts.creditsBadge ?? null,
              appVersion: opts.appVersion ?? null,
              showTeams: opts.teamsProjectsUi,
              ...(opts.envCount !== undefined ? { envCount: opts.envCount } : {}),
              ...(opts.workspaces !== undefined ? { workspaces: [...opts.workspaces] } : {}),
              ...(opts.activeWorkspaceId !== undefined
                ? { activeWorkspaceId: opts.activeWorkspaceId }
                : {}),
              testId: "sidebar-account-menu-trigger"
            },
            onEmit: {
              Picked: ({ action }) => opts.onPickedAccountAction(action),
              PickedWorkspace: ({ workspaceId }) =>
                opts.onPickedWorkspace ? opts.onPickedWorkspace(workspaceId) : undefined
            }
          })
        : opts.isDesktop
          ? SidebarFooterRow(h, {
              onClick: opts.onDesktopSignIn,
              testId: "sidebar-signin-btn",
              title: "Sign in to OpenAgents Cloud",
              children: [
                h.div.class("flex min-w-0 items-center gap-2").children(
                  Icon(h, { name: "user", size: 13, className: "text-secondary shrink-0" }),
                  h.span.class("oa-text-12 truncate text-primary").children("Sign in")
                )
              ]
            })
          : SidebarFooterRow(h, {
              href: "/login",
              testId: "sidebar-signin-btn",
              title: "Sign in to OpenAgents",
              children: [
                h.div.class("flex min-w-0 items-center gap-2").children(
                  Icon(h, { name: "user", size: 13, className: "text-secondary shrink-0" }),
                  h.span.class("oa-text-12 truncate text-primary").children("Sign in")
                )
              ]
            })
      : null
  ]
}
