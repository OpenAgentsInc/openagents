import type { Html } from "effect/ui/html"
import {
  formatBillingAddress,
  type BillingAddress,
  type WorkspaceRateLimits
} from "@openagentsinc/shared/billing.ts"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import type { GatewayPromptCacheMode } from "@openagentsinc/shared/mesh.ts"
import type { EncryptionTier, OfflineSyncPreference } from "@openagentsinc/shared/mode.ts"
import { USAGE_TIME_ZONE_OPTIONS } from "@openagentsinc/shared/usage.ts"
import { Alert } from "./Alert.ts"
import { Button, ButtonLink } from "./Button.ts"
import { Icon } from "./Icon.ts"
import { Input } from "./Input.ts"
import { Select } from "./Select.ts"
import { Switch } from "./Switch.ts"
import { SettingsAdvanced, SettingsRow, SettingsSection } from "./workbench/SettingsSection.ts"

/**
 * Reusable Darklit v2 Organization & Workspace Settings Panels (`@openagentsinc/ui`):
 *   - `ConsoleOrgOverviewPanel`: Workspace header (avatar, inline rename, ID),
 *     Billing information (plan, billing email, billing address), My profile,
 *     and Leave workspace / Log out actions.
 *   - `ConsoleMembersPanel`: Team member directory, role switcher, invite by email,
 *     and pending invitations list.
 *   - `ConsoleWorkspacesPanel`: Personal + Team workspaces switcher and creation.
 *   - `ConsoleRateLimitsPanel`: Plan rate limits (RPM, input/output TPM, sandboxes)
 *     and editable monthly USD spend cap with 75%/95% alert thresholds.
 *   - `ConsolePrivacyPanel`: Zero Data Retention (ZDR), Encryption tier, Offline sync,
 *     Prompt cache policy, and Policy/Trust links.
 */

// ---------------------------------------------------------------------------
// 1. Overview Panel (General / Organization overview)
// ---------------------------------------------------------------------------

export interface ConsoleOrgOverviewPanelOptions<Msg> {
  readonly workspaceName: string
  readonly workspaceId: string
  readonly isTeamWorkspace: boolean
  readonly canRenameWorkspace?: boolean | undefined
  readonly canLeaveWorkspace?: boolean | undefined
  readonly renamingWorkspace?: boolean | undefined
  readonly workspaceNameDraft?: string | undefined
  readonly savingWorkspaceName?: boolean | undefined

  readonly planLabel: string
  readonly billingModelLabel: string
  readonly billingEmail?: string | null | undefined
  readonly billingAddress?: BillingAddress | null | undefined

  readonly displayName: string
  readonly email: string
  readonly accountId: string
  readonly timeZonePref: string
  readonly activeTimeZone: string
  readonly openAdvancedIds: ReadonlyArray<string>
  readonly notice?: string | null | undefined
  readonly error?: string | null | undefined
  readonly testId?: string | undefined

  readonly onToggleRenameWorkspace?: ((open: boolean) => Msg) | undefined
  readonly onChangeWorkspaceNameDraft?: ((value: string) => Msg) | undefined
  readonly onSaveWorkspaceName?: Msg | undefined
  readonly onEditBillingEmail?: Msg | undefined
  readonly onEditBillingAddress?: Msg | undefined
  readonly onChangeTimeZone?: ((timeZone: string) => Msg) | undefined
  readonly onToggleAdvanced?: ((id: string, open: boolean) => Msg) | undefined
  readonly onLeaveWorkspace?: Msg | undefined
  readonly onLogOut?: Msg | undefined
}

export const ConsoleOrgOverviewPanel = <Msg>(
  h: Html.H<Msg>,
  options: ConsoleOrgOverviewPanelOptions<Msg>
) => {
  const initial = (options.workspaceName.trim()[0] ?? "O").toUpperCase()
  const formattedAddress = formatBillingAddress(options.billingAddress)
  const tzItems = USAGE_TIME_ZONE_OPTIONS.map((o) => ({
    value: o.value,
    label: o.value === "auto" ? `Auto (${options.activeTimeZone})` : o.label
  }))

  return h.div
    .class("oa-console-org")
    .attrs({ "data-testid": options.testId ?? "console-org-overview" })
    .children(
      options.error ? Alert(h, { color: "danger", title: options.error }) : null,
      options.notice ? Alert(h, { color: "success", title: options.notice }) : null,

      // Workspace identity header (avatar + inline rename + quiet ID)
      h.div.class("oa-console-org-hero").children(
        h.span.class("oa-console-org-avatar").attrs({ "aria-hidden": "true" }).children(initial),
        h.div.class("oa-console-org-identity").children(
          options.renamingWorkspace === true
            ? h.div.class("oa-console-inline-row").children(
                Input(h, {
                  value: options.workspaceNameDraft ?? options.workspaceName,
                  placeholder: "Workspace name",
                  ariaLabel: "Workspace name",
                  size: "sm",
                  testId: "org-rename-input",
                  ...(options.onChangeWorkspaceNameDraft !== undefined
                    ? { onInput: options.onChangeWorkspaceNameDraft }
                    : {})
                }),
                Button(h, {
                  variant: "solid",
                  color: "primary",
                  size: "xs",
                  loading: options.savingWorkspaceName === true,
                  attrs: { "data-testid": "org-rename-save" },
                  ...(options.onSaveWorkspaceName !== undefined
                    ? { onClick: options.onSaveWorkspaceName }
                    : {}),
                  children: "Save"
                }),
                Button(h, {
                  variant: "ghost",
                  color: "secondary",
                  size: "xs",
                  ...(options.onToggleRenameWorkspace !== undefined
                    ? { onClick: options.onToggleRenameWorkspace(false) }
                    : {}),
                  children: "Cancel"
                })
              )
            : h.div.class("oa-console-inline-actions").children(
                h.h2
                  .class("oa-console-org-name")
                  .attrs({ "data-testid": "org-workspace-name" })
                  .children(options.workspaceName),
                options.canRenameWorkspace === true && options.onToggleRenameWorkspace !== undefined
                  ? Button(h, {
                      variant: "ghost",
                      color: "secondary",
                      size: "xs",
                      attrs: {
                        "aria-label": "Rename workspace",
                        "data-testid": "org-rename-btn"
                      },
                      onClick: options.onToggleRenameWorkspace(true),
                      children: Icon(h, { name: "pencil", size: 14 })
                    })
                  : null
              ),
          h.span.class("oa-console-muted-meta").children(
            options.isTeamWorkspace ? "Team" : "Personal"
          )
        )
      ),

      // Billing information section
      SettingsSection(h, {
        key: "org-billing-info",
        title: "Billing",
        rows: [
          SettingsRow(h, {
            key: "billing-plan",
            icon: "credit-card",
            pair: {
              primary: "Plan",
              muted: `${options.planLabel} · ${options.billingModelLabel}`
            },
            control: ButtonLink(h, {
              href: "/settings/billing",
              variant: "ghost",
              color: "secondary",
              size: "xs",
              children: "Manage"
            })
          }),
          SettingsRow(h, {
            key: "billing-email",
            pair: {
              primary: "Email",
              muted: options.billingEmail ?? options.email
            },
            control:
              options.onEditBillingEmail !== undefined
                ? Button(h, {
                    variant: "outline",
                    color: "secondary",
                    size: "xs",
                    attrs: { "data-testid": "org-edit-billing-email" },
                    onClick: options.onEditBillingEmail,
                    children: "Edit"
                  })
                : ButtonLink(h, {
                    href: "/settings/billing",
                    variant: "outline",
                    color: "secondary",
                    size: "xs",
                    children: "Edit"
                  })
          }),
          SettingsRow(h, {
            key: "billing-address",
            pair: {
              primary: "Address",
              muted: formattedAddress.length > 0 ? formattedAddress : "Not set"
            },
            control:
              options.onEditBillingAddress !== undefined
                ? Button(h, {
                    variant: "outline",
                    color: "secondary",
                    size: "xs",
                    attrs: { "data-testid": "org-edit-billing-address" },
                    onClick: options.onEditBillingAddress,
                    children: formattedAddress.length > 0 ? "Edit" : "Add"
                  })
                : ButtonLink(h, {
                    href: "/settings/billing",
                    variant: "outline",
                    color: "secondary",
                    size: "xs",
                    children: formattedAddress.length > 0 ? "Edit" : "Add"
                  })
          })
        ]
      }),

      // My profile section
      SettingsSection(h, {
        key: "org-my-profile",
        title: "Profile",
        rows: [
          SettingsRow(h, {
            key: "profile-name",
            ring: { state: "person", size: 12 },
            pair: { primary: "Name", muted: options.displayName }
          }),
          SettingsRow(h, {
            key: "profile-email",
            pair: { primary: "Email", muted: options.email }
          }),
          SettingsRow(h, {
            key: "profile-tz",
            pair: { primary: "Timezone", muted: options.activeTimeZone },
            control: Select(h, {
              key: "org-timezone-select",
              props: {
                value: options.timeZonePref,
                size: "xs",
                ariaLabel: "Timezone",
                testId: "settings-timezone-select",
                items: tzItems
              },
              onEmit: options.onChangeTimeZone
                ? { Picked: ({ value }) => options.onChangeTimeZone!(value) }
                : undefined
            })
          }),
          SettingsRow(h, {
            key: "profile-theme",
            pair: { primary: "Appearance", muted: "Darklit" }
          }),
          SettingsRow(h, {
            key: "profile-session",
            pair: { primary: "Session", muted: "Active" },
            control: Button(h, {
              variant: "outline",
              color: "secondary",
              size: "xs",
              attrs: { "data-testid": "org-logout-btn" },
              ...(options.onLogOut !== undefined ? { onClick: options.onLogOut } : {}),
              children: "Log out"
            })
          })
        ],
        after: [
          SettingsAdvanced(h, {
            id: "account-meta",
            openIds: options.openAdvancedIds,
            onToggle: (id, open) =>
              options.onToggleAdvanced !== undefined
                ? options.onToggleAdvanced(id, open)
                : (undefined as unknown as Msg),
            rows: [
              SettingsRow(h, {
                key: "account-id",
                pair: { primary: "Account ID", muted: options.accountId }
              }),
              SettingsRow(h, {
                key: "workspace-id",
                pair: { primary: "Workspace ID", muted: options.workspaceId }
              })
            ]
          })
        ]
      }),

      options.isTeamWorkspace && options.canLeaveWorkspace === true && options.onLeaveWorkspace !== undefined
        ? h.div.class("oa-console-danger-row").children(
            Button(h, {
              variant: "outline",
              color: "danger",
              size: "sm",
              attrs: { "data-testid": "org-leave-workspace-btn" },
              onClick: options.onLeaveWorkspace,
              children: "Leave workspace"
            })
          )
        : null
    )
}

// ---------------------------------------------------------------------------
// 2. Members Panel
// ---------------------------------------------------------------------------

export interface ConsoleMemberItem {
  readonly accountId: string
  readonly displayName: string
  readonly email: string
  readonly role: "owner" | "admin" | "member" | "viewer"
  readonly isSelf?: boolean | undefined
}

export interface ConsoleInvitationItem {
  readonly id: string
  readonly email: string
  readonly role: "owner" | "admin" | "member" | "viewer"
}

export interface ConsoleMembersPanelOptions<Msg> {
  readonly workspaceName: string
  readonly isTeamWorkspace: boolean
  readonly canManage: boolean
  readonly members: ReadonlyArray<ConsoleMemberItem>
  readonly invitations: ReadonlyArray<ConsoleInvitationItem>
  readonly inviteEmailDraft: string
  readonly inviteRoleDraft: "admin" | "member" | "viewer"
  readonly inviting?: boolean | undefined
  readonly notice?: string | null | undefined
  readonly error?: string | null | undefined
  readonly testId?: string | undefined

  readonly onChangeInviteEmail?: ((value: string) => Msg) | undefined
  readonly onChangeInviteRole?: ((role: "admin" | "member" | "viewer") => Msg) | undefined
  readonly onSubmitInvite?: Msg | undefined
  readonly onUpdateRole?: ((memberId: string, role: "owner" | "admin" | "member" | "viewer") => Msg) | undefined
  readonly onRemoveMember?: ((memberId: string) => Msg) | undefined
  readonly onRevokeInvitation?: ((inviteId: string) => Msg) | undefined
}

export const ConsoleMembersPanel = <Msg>(
  h: Html.H<Msg>,
  options: ConsoleMembersPanelOptions<Msg>
) =>
  h.div
    .class("oa-console-org")
    .attrs({ "data-testid": options.testId ?? "console-members-panel" })
    .children(
      options.error ? Alert(h, { color: "danger", title: options.error }) : null,
      options.notice ? Alert(h, { color: "success", title: options.notice }) : null,

      !options.isTeamWorkspace
        ? h.div.class("oa-console-card").children(
            h.div.class("oa-console-card-head").children(
              h.span.class("oa-console-label").children("Personal"),
              ButtonLink(h, {
                href: "/settings/workspaces",
                variant: "solid",
                color: "primary",
                size: "xs",
                children: "New workspace"
              })
            )
          )
        : h.div.class("oa-console-org").children(
            options.canManage
              ? h.div.class("oa-console-card").attrs({ "data-testid": "members-invite-card" }).children(
                  h.h2.class("oa-console-card-title").children(`Invite to ${options.workspaceName}`),
                  h.div.class("oa-console-inline-row").children(
                    Input(h, {
                      value: options.inviteEmailDraft,
                      placeholder: "teammate@company.com",
                      ariaLabel: "Member email",
                      size: "sm",
                      testId: "members-invite-email",
                      ...(options.onChangeInviteEmail !== undefined
                        ? { onInput: options.onChangeInviteEmail }
                        : {})
                    }),
                    Select(h, {
                      key: "members-invite-role",
                      props: {
                        value: options.inviteRoleDraft,
                        size: "sm",
                        ariaLabel: "Member role",
                        testId: "members-invite-role",
                        items: [
                          { value: "member", label: "Member" },
                          { value: "admin", label: "Admin" },
                          { value: "viewer", label: "Viewer" }
                        ]
                      },
                      onEmit: options.onChangeInviteRole
                        ? {
                            Picked: ({ value }) =>
                              options.onChangeInviteRole!(value as "admin" | "member" | "viewer")
                          }
                        : undefined
                    }),
                    Button(h, {
                      variant: "solid",
                      color: "primary",
                      size: "sm",
                      loading: options.inviting === true,
                      disabled:
                        options.inviting === true || options.inviteEmailDraft.trim().length === 0,
                      attrs: { "data-testid": "members-invite-submit" },
                      ...(options.onSubmitInvite !== undefined
                        ? { onClick: options.onSubmitInvite }
                        : {}),
                      children: "Invite"
                    })
                  )
                )
              : null,

            SettingsSection(h, {
              key: "members-list",
              title: "Members",
              rows: options.members.map((member) =>
                SettingsRow(h, {
                  key: member.accountId,
                  ring: { state: "person", size: 12 },
                  pair: {
                    primary: member.isSelf ? `${member.displayName} (You)` : member.displayName,
                    muted: member.email || member.role
                  },
                  control: h.div.class("oa-console-inline-actions").children(
                    options.canManage && !member.isSelf && options.onUpdateRole !== undefined
                      ? Select(h, {
                          key: `member-role-${member.accountId}`,
                          props: {
                            value: member.role,
                            size: "xs",
                            ariaLabel: `Role for ${member.displayName}`,
                            testId: `member-role-${member.accountId}`,
                            items: [
                              { value: "owner", label: "Owner" },
                              { value: "admin", label: "Admin" },
                              { value: "member", label: "Member" },
                              { value: "viewer", label: "Viewer" }
                            ]
                          },
                          onEmit: {
                            Picked: ({ value }) =>
                              options.onUpdateRole!(
                                member.accountId,
                                value as "owner" | "admin" | "member" | "viewer"
                              )
                          }
                        })
                      : h.span.class("oa-console-muted-meta").children(member.role),
                    options.canManage && !member.isSelf && options.onRemoveMember !== undefined
                      ? Button(h, {
                          variant: "ghost",
                          color: "danger",
                          size: "xs",
                          attrs: { "data-testid": `member-remove-${member.accountId}` },
                          onClick: options.onRemoveMember(member.accountId),
                          children: "Remove"
                        })
                      : null
                  )
                })
              )
            }),

            options.invitations.length > 0
              ? SettingsSection(h, {
                  key: "members-invitations",
                  title: "Invites",
                  rows: options.invitations.map((inv) =>
                    SettingsRow(h, {
                      key: inv.id,
                      ring: { state: "semantic", tone: "warn", size: 10 },
                      pair: { primary: inv.email, muted: inv.role },
                      control:
                        options.canManage && options.onRevokeInvitation !== undefined
                          ? Button(h, {
                              variant: "ghost",
                              color: "danger",
                              size: "xs",
                              attrs: { "data-testid": `invite-revoke-${inv.id}` },
                              onClick: options.onRevokeInvitation(inv.id),
                              children: "Revoke"
                            })
                          : undefined
                    })
                  )
                })
              : null
          )
    )

// ---------------------------------------------------------------------------
// 3. Workspaces Panel
// ---------------------------------------------------------------------------

export interface ConsoleWorkspaceItem {
  readonly id: string | null
  readonly name: string
  readonly planLabel: string
  readonly memberCount: number
  readonly active: boolean
}

export interface ConsolePendingWorkspaceInvitation {
  readonly id: string
  readonly teamName: string
  readonly role: "owner" | "admin" | "member" | "viewer"
}

export interface ConsoleWorkspacesPanelOptions<Msg> {
  readonly workspaces: ReadonlyArray<ConsoleWorkspaceItem>
  readonly pendingInvitations?: ReadonlyArray<ConsolePendingWorkspaceInvitation> | undefined
  readonly acceptingInviteId?: string | null | undefined
  readonly newWorkspaceName: string
  readonly creatingWorkspace?: boolean | undefined
  readonly notice?: string | null | undefined
  readonly error?: string | null | undefined
  readonly testId?: string | undefined

  readonly onChangeNewWorkspaceName?: ((value: string) => Msg) | undefined
  readonly onSubmitCreateWorkspace?: Msg | undefined
  readonly onSelectWorkspace?: ((teamId: string | null) => Msg) | undefined
  readonly onAcceptInvitation?: ((inviteId: string) => Msg) | undefined
}

export const ConsoleWorkspacesPanel = <Msg>(
  h: Html.H<Msg>,
  options: ConsoleWorkspacesPanelOptions<Msg>
) =>
  h.div
    .class("oa-console-org")
    .attrs({ "data-testid": options.testId ?? "console-workspaces-panel" })
    .children(
      options.error ? Alert(h, { color: "danger", title: options.error }) : null,
      options.notice ? Alert(h, { color: "success", title: options.notice }) : null,

      h.div.class("oa-console-card").children(
        h.h2.class("oa-console-card-title").children("New workspace"),
        h.div.class("oa-console-inline-row").children(
          Input(h, {
            value: options.newWorkspaceName,
            placeholder: "Acme",
            ariaLabel: "Workspace name",
            size: "sm",
            testId: "workspaces-create-input",
            ...(options.onChangeNewWorkspaceName !== undefined
              ? { onInput: options.onChangeNewWorkspaceName }
              : {})
          }),
          Button(h, {
            variant: "solid",
            color: "primary",
            size: "sm",
            loading: options.creatingWorkspace === true,
            disabled:
              options.creatingWorkspace === true || options.newWorkspaceName.trim().length === 0,
            attrs: { "data-testid": "workspaces-create-submit" },
            ...(options.onSubmitCreateWorkspace !== undefined
              ? { onClick: options.onSubmitCreateWorkspace }
              : {}),
            children: "Create"
          })
        )
      ),

      options.pendingInvitations !== undefined && options.pendingInvitations.length > 0
        ? SettingsSection(h, {
            key: "workspaces-pending-invitations",
            title: "Invites",
            rows: options.pendingInvitations.map((inv) =>
              SettingsRow(h, {
                key: inv.id,
                ring: { state: "semantic", tone: "warn", size: 10 },
                pair: {
                  primary: inv.teamName,
                  muted: inv.role
                },
                control:
                  options.onAcceptInvitation !== undefined
                    ? Button(h, {
                        variant: "solid",
                        color: "primary",
                        size: "xs",
                        loading: options.acceptingInviteId === inv.id,
                        disabled: options.acceptingInviteId === inv.id,
                        attrs: { "data-testid": `workspace-accept-invite-${inv.id}` },
                        onClick: options.onAcceptInvitation(inv.id),
                        children: "Accept"
                      })
                    : undefined
              })
            )
          })
        : null,

      SettingsSection(h, {
        key: "workspaces-directory",
        title: "Workspaces",
        rows: options.workspaces.map((ws) =>
          SettingsRow(h, {
            key: ws.id ?? "personal",
            ring: ws.active
              ? { state: "semantic", tone: "ok", size: 10 }
              : { state: "idle", size: 10 },
            pair: {
              primary: ws.name,
              muted: `${ws.planLabel} · ${ws.memberCount} ${ws.memberCount === 1 ? "member" : "members"}`
            },
            control: ws.active
              ? h.span.class("oa-console-muted-meta").children("Current")
              : options.onSelectWorkspace !== undefined
                ? Button(h, {
                    variant: "outline",
                    color: "secondary",
                    size: "xs",
                    attrs: { "data-testid": `workspace-switch-${ws.id ?? "personal"}` },
                    onClick: options.onSelectWorkspace(ws.id),
                    children: "Switch"
                  })
                : undefined
          })
        )
      })
    )

// ---------------------------------------------------------------------------
// 4. Rate Limits & Monthly Spend Cap Panel
// ---------------------------------------------------------------------------

export interface ConsoleRateLimitsPanelOptions<Msg> {
  readonly rateLimits: WorkspaceRateLimits
  readonly budgetDraftUsd: string
  readonly savingBudget?: boolean | undefined
  readonly notice?: string | null | undefined
  readonly error?: string | null | undefined
  readonly testId?: string | undefined

  readonly onChangeBudgetDraft?: ((value: string) => Msg) | undefined
  readonly onSaveBudget?: Msg | undefined
  readonly onClearBudget?: Msg | undefined
}

export const ConsoleRateLimitsPanel = <Msg>(
  h: Html.H<Msg>,
  options: ConsoleRateLimitsPanelOptions<Msg>
) => {
  const rl = options.rateLimits
  const capText =
    rl.monthlyBudgetUsdMicros !== null ? formatUsdCredits(rl.monthlyBudgetUsdMicros) : "No cap"
  const pct =
    rl.monthlyBudgetUsdMicros !== null && rl.monthlyBudgetUsdMicros > 0
      ? Math.min(100, Math.round((rl.monthSpendUsdMicros / rl.monthlyBudgetUsdMicros) * 100))
      : 0

  return h.div
    .class("oa-console-org")
    .attrs({ "data-testid": options.testId ?? "console-rate-limits-panel" })
    .children(
      options.error ? Alert(h, { color: "danger", title: options.error }) : null,
      options.notice ? Alert(h, { color: "success", title: options.notice }) : null,

      SettingsSection(h, {
        key: "rate-limits-tier",
        title: "Rate limits",
        rows: [
          SettingsRow(h, {
            key: "rl-plan",
            ring: { state: "semantic", tone: "ok", size: 10 },
            pair: { primary: "Plan", muted: `${rl.planLabel} · ${rl.billingModelLabel}` },
            control: ButtonLink(h, {
              href: "/pricing",
              native: true,
              variant: "outline",
              color: "secondary",
              size: "xs",
              children: "Plans"
            })
          }),
          SettingsRow(h, {
            key: "rl-rpm",
            pair: {
              primary: "RPM",
              muted: rl.requestsPerMinute.toLocaleString()
            }
          }),
          SettingsRow(h, {
            key: "rl-itpm",
            pair: {
              primary: "Input / min",
              muted: rl.inputTokensPerMinute.toLocaleString()
            }
          }),
          SettingsRow(h, {
            key: "rl-otpm",
            pair: {
              primary: "Output / min",
              muted: rl.outputTokensPerMinute.toLocaleString()
            }
          }),
          SettingsRow(h, {
            key: "rl-sandboxes",
            pair: {
              primary: "Sandboxes",
              muted: rl.concurrentSandboxes.toLocaleString()
            }
          })
        ]
      }),

      h.section.class("oa-console-card").attrs({ "data-testid": "rate-limits-spend-cap-card" }).children(
        h.div.class("oa-console-card-head").children(
          h.h2.class("oa-console-card-title").children("Spend cap"),
          h.span.class("oa-console-muted-meta").children(
            `${formatUsdCredits(rl.monthSpendUsdMicros)} / ${capText}`
          )
        ),
        rl.monthlyBudgetUsdMicros !== null
          ? h.div.class("oa-console-breakdown-track").children(
              h.span
                .class("oa-console-breakdown-bar")
                .attrs({
                  "data-tone": rl.alert95Reached ? "alert" : rl.alert75Reached ? "warn" : "ok"
                })
                .style({ width: `${pct}%` })
            )
          : null,
        h.div.class("oa-console-inline-row").children(
          Input(h, {
            value: options.budgetDraftUsd,
            placeholder: "USD cap",
            ariaLabel: "Monthly spend cap USD",
            size: "sm",
            testId: "rate-limits-cap-input",
            ...(options.onChangeBudgetDraft !== undefined
              ? { onInput: options.onChangeBudgetDraft }
              : {})
          }),
          Button(h, {
            variant: "solid",
            color: "primary",
            size: "sm",
            loading: options.savingBudget === true,
            attrs: { "data-testid": "rate-limits-cap-save" },
            ...(options.onSaveBudget !== undefined ? { onClick: options.onSaveBudget } : {}),
            children: "Save"
          }),
          rl.monthlyBudgetUsdMicros !== null && options.onClearBudget !== undefined
            ? Button(h, {
                variant: "ghost",
                color: "secondary",
                size: "sm",
                attrs: { "data-testid": "rate-limits-cap-clear" },
                onClick: options.onClearBudget,
                children: "Remove"
              })
            : null
        )
      )
    )
}

// ---------------------------------------------------------------------------
// 5. Data & Privacy Panel
// ---------------------------------------------------------------------------

export interface ConsolePrivacyPanelOptions<Msg> {
  readonly zdrPreferred: boolean
  readonly encryptionTier: EncryptionTier
  readonly offlineSyncPreference: OfflineSyncPreference
  readonly promptCacheMode: GatewayPromptCacheMode
  readonly saving?: boolean | undefined
  readonly notice?: string | null | undefined
  readonly error?: string | null | undefined
  readonly testId?: string | undefined

  readonly onToggleZdr?: ((enabled: boolean) => Msg) | undefined
  readonly onChangeEncryptionTier?: ((tier: EncryptionTier) => Msg) | undefined
  readonly onChangeOfflineSync?: ((pref: OfflineSyncPreference) => Msg) | undefined
  readonly onChangePromptCache?: ((mode: GatewayPromptCacheMode) => Msg) | undefined
}

export const ConsolePrivacyPanel = <Msg>(
  h: Html.H<Msg>,
  options: ConsolePrivacyPanelOptions<Msg>
) =>
  h.div
    .class("oa-console-org")
    .attrs({ "data-testid": options.testId ?? "console-privacy-panel" })
    .children(
      options.error ? Alert(h, { color: "danger", title: options.error }) : null,
      options.notice ? Alert(h, { color: "success", title: options.notice }) : null,

      SettingsSection(h, {
        key: "privacy-controls",
        title: "Data & privacy",
        rows: [
          SettingsRow(h, {
            key: "privacy-zdr",
            icon: "lock",
            pair: {
              primary: "Zero data retention",
              muted: options.zdrPreferred ? "Confidential TEE" : "Standard cloud"
            },
            control: Switch(h, {
              checked: options.zdrPreferred,
              disabled: options.onToggleZdr === undefined,
              ariaLabel: "Zero data retention",
              testId: "privacy-zdr-switch",
              onCheckedChange: options.onToggleZdr ?? (() => undefined as unknown as Msg)
            })
          }),
          SettingsRow(h, {
            key: "privacy-encryption",
            icon: "shield",
            pair: {
              primary: "Encryption tier",
              muted:
                options.encryptionTier === "e2ee_pq"
                  ? "End-to-end"
                  : options.encryptionTier === "pro_tee"
                    ? "Confidential TEE"
                    : "Cloud CMEK"
            },
            control: Select(h, {
              key: "privacy-encryption-select",
              props: {
                value: options.encryptionTier,
                size: "xs",
                ariaLabel: "Encryption tier",
                testId: "privacy-encryption-select",
                items: [
                  { value: "pro_tee", label: "Confidential TEE" },
                  { value: "e2ee_pq", label: "End-to-end" },
                  { value: "pro_cloud_cmek", label: "Cloud CMEK" }
                ]
              },
              onEmit: options.onChangeEncryptionTier
                ? {
                    Picked: ({ value }) =>
                      options.onChangeEncryptionTier!(value as EncryptionTier)
                  }
                : undefined
            })
          }),
          SettingsRow(h, {
            key: "privacy-sync",
            pair: {
              primary: "Cloud sync",
              muted:
                options.offlineSyncPreference === "local_only"
                  ? "Local only"
                  : options.offlineSyncPreference === "all"
                    ? "All threads"
                    : "Selective"
            },
            control: Select(h, {
              key: "privacy-sync-select",
              props: {
                value: options.offlineSyncPreference,
                size: "xs",
                ariaLabel: "Cloud sync policy",
                testId: "privacy-sync-select",
                items: [
                  { value: "selective", label: "Selective" },
                  { value: "all", label: "All threads" },
                  { value: "local_only", label: "Local only" }
                ]
              },
              onEmit: options.onChangeOfflineSync
                ? {
                    Picked: ({ value }) =>
                      options.onChangeOfflineSync!(value as OfflineSyncPreference)
                  }
                : undefined
            })
          }),
          SettingsRow(h, {
            key: "privacy-cache",
            pair: {
              primary: "Prompt cache",
              muted: options.promptCacheMode
            },
            control: Select(h, {
              key: "privacy-cache-select",
              props: {
                value: options.promptCacheMode,
                size: "xs",
                ariaLabel: "Prompt cache mode",
                testId: "privacy-cache-select",
                items: [
                  { value: "on", label: "On" },
                  { value: "passthrough", label: "Passthrough" },
                  { value: "off", label: "Off" },
                  { value: "require", label: "Require" }
                ]
              },
              onEmit: options.onChangePromptCache
                ? {
                    Picked: ({ value }) =>
                      options.onChangePromptCache!(value as GatewayPromptCacheMode)
                  }
                : undefined
            })
          })
        ]
      }),

      SettingsSection(h, {
        key: "privacy-policies",
        title: "Legal",
        rows: [
          SettingsRow(h, {
            key: "policy-privacy",
            icon: "file-text",
            pair: { primary: "Privacy", muted: "openagents.com/privacy" },
            control: ButtonLink(h, {
              href: "/privacy",
              native: true,
              variant: "ghost",
              color: "secondary",
              size: "xs",
              children: "View"
            })
          }),
          SettingsRow(h, {
            key: "policy-terms",
            icon: "file-text",
            pair: { primary: "Terms", muted: "openagents.com/terms" },
            control: ButtonLink(h, {
              href: "/terms",
              native: true,
              variant: "ghost",
              color: "secondary",
              size: "xs",
              children: "View"
            })
          })
        ]
      })
    )
