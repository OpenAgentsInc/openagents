import type { Html } from "effect/ui/html"
import { Schema } from "effect"
import { Alert, Badge, Button, EmptyMessage, Input, LoadingIndicator, Select, Tabs } from "@openagentsinc/ui/primitives"
import { Icon } from "@openagentsinc/ui/icons"
import { AppProjectItem, AppProjectWorkspaceData } from "../pages/ProjectsPage.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle
} from "@openagentsinc/ui/ai"

export const APP_PERSONAL_TEAM_VALUE = "__personal__"

export const AppTeamItem = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  slug: Schema.String,
  description: Schema.String,
  plan: Schema.String,
  status: Schema.String,
  role: Schema.String,
  memberCount: Schema.Number,
  projectCount: Schema.Number,
  updatedAtMs: Schema.Number
})
export type AppTeamItem = typeof AppTeamItem.Type

export const AppTeamMemberItem = Schema.Struct({
  teamId: Schema.String,
  accountId: Schema.String,
  role: Schema.String,
  email: Schema.NullOr(Schema.String),
  displayName: Schema.NullOr(Schema.String),
  joinedAtMs: Schema.Number
})
export type AppTeamMemberItem = typeof AppTeamMemberItem.Type

export const AppTeamInvitationItem = Schema.Struct({
  id: Schema.String,
  teamId: Schema.String,
  teamName: Schema.String,
  email: Schema.String,
  role: Schema.String,
  status: Schema.String,
  createdAtMs: Schema.Number
})
export type AppTeamInvitationItem = typeof AppTeamInvitationItem.Type

export const AppTeamDetails = Schema.Struct({
  teamId: Schema.String,
  members: Schema.Array(AppTeamMemberItem),
  invitations: Schema.Array(AppTeamInvitationItem)
})
export type AppTeamDetails = typeof AppTeamDetails.Type

export const AppWorkspaceView = Schema.Literals([
  "chat",
  "settings",
  "environments",
  "teams",
  "projects",
  "project",
  "voice",
  "swarm"
])
export type AppWorkspaceView = typeof AppWorkspaceView.Type

export const AppTeamsProjectsState = Schema.Struct({
  loaded: Schema.Boolean,
  loading: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
  activeTeamId: Schema.NullOr(Schema.String),
  activeProjectId: Schema.NullOr(Schema.String),
  teams: Schema.Array(AppTeamItem),
  pendingInvitations: Schema.Array(AppTeamInvitationItem),
  projects: Schema.Array(AppProjectItem),
  cachedRepos: Schema.Array(Schema.String),
  projectsCollapsed: Schema.Boolean,

  // Teams view state
  teamsTab: Schema.Literals(["teams", "members", "invitations"]),
  inspectedTeamId: Schema.NullOr(Schema.String),
  teamDetails: Schema.NullOr(AppTeamDetails),
  teamFormMode: Schema.Literals(["none", "create", "edit"]),
  teamEditingId: Schema.NullOr(Schema.String),
  teamDraftName: Schema.String,
  teamDraftDescription: Schema.String,
  teamDraftPlan: Schema.String,
  teamInviteEmail: Schema.String,
  teamInviteRole: Schema.String,

  // Projects view state
  projectSearch: Schema.String,
  showArchivedProjects: Schema.Boolean,
  projectFormMode: Schema.Literals(["none", "create", "edit"]),
  projectEditingId: Schema.NullOr(Schema.String),
  projectDraftName: Schema.String,
  projectDraftGoal: Schema.String,
  projectDraftDescription: Schema.String,
  projectDraftInstructions: Schema.String,
  projectDraftRepos: Schema.Array(Schema.String),
  projectRepoInput: Schema.String,
  projectDraftVisibility: Schema.String,
  projectDraftPinned: Schema.Boolean,
  projectAdvancedOpen: Schema.Boolean,

  // Project workspace view state
  workspaceTab: Schema.Literals(["coordinator", "threads", "settings"]),
  workspaceLoading: Schema.Boolean,
  workspace: Schema.NullOr(AppProjectWorkspaceData),
  coordinatorDraft: Schema.String,
  coordinatorReply: Schema.NullOr(Schema.String),
  threadDraftTitle: Schema.String,
  threadDraftPrompt: Schema.String
})
export type AppTeamsProjectsState = typeof AppTeamsProjectsState.Type

export const INITIAL_APP_TEAMS_PROJECTS_STATE: AppTeamsProjectsState = {
  loaded: false,
  loading: false,
  busy: false,
  error: null,
  notice: null,
  activeTeamId: null,
  activeProjectId: null,
  teams: [],
  pendingInvitations: [],
  projects: [],
  cachedRepos: [],
  projectsCollapsed: false,

  teamsTab: "teams",
  inspectedTeamId: null,
  teamDetails: null,
  teamFormMode: "none",
  teamEditingId: null,
  teamDraftName: "",
  teamDraftDescription: "",
  teamDraftPlan: "free",
  teamInviteEmail: "",
  teamInviteRole: "member",

  projectSearch: "",
  showArchivedProjects: false,
  projectFormMode: "none",
  projectEditingId: null,
  projectDraftName: "",
  projectDraftGoal: "",
  projectDraftDescription: "",
  projectDraftInstructions: "",
  projectDraftRepos: [],
  projectRepoInput: "",
  projectDraftVisibility: "team",
  projectDraftPinned: false,
  projectAdvancedOpen: false,

  workspaceTab: "coordinator",
  workspaceLoading: false,
  workspace: null,
  coordinatorDraft: "",
  coordinatorReply: null,
  threadDraftTitle: "",
  threadDraftPrompt: ""
}

export interface AppCloudApiReply {
  readonly ok: boolean
  readonly status: number
  readonly data: Record<string, unknown> | null
  readonly error: string | null
}

const asRecord = (raw: unknown): Record<string, unknown> | null =>
  typeof raw === "object" && raw !== null && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : null

const str = (rec: Record<string, unknown>, key: string, fallback = ""): string =>
  typeof rec[key] === "string" ? (rec[key] as string) : fallback

const num = (rec: Record<string, unknown>, key: string, fallback = 0): number =>
  typeof rec[key] === "number" && Number.isFinite(rec[key] as number)
    ? (rec[key] as number)
    : fallback

export const callAppCloudApi = async (
  invokeRpc: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs?: number
  ) => Promise<T | null>,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: Record<string, unknown>
): Promise<AppCloudApiReply> => {
  const rpcRes = await invokeRpc<Record<string, unknown>>(
    "cloudApi",
    {
      httpMethod: method,
      path,
      ...(body !== undefined ? { payload: body } : {})
    },
    25_000
  )
  if (rpcRes !== null) {
    const ok = rpcRes["ok"] === true
    const status = typeof rpcRes["status"] === "number" ? rpcRes["status"] : ok ? 200 : 0
    const data = asRecord(rpcRes["data"])
    const error =
      !ok && typeof rpcRes["error"] === "string" && rpcRes["error"].trim().length > 0
        ? rpcRes["error"].trim()
        : !ok
          ? `Request failed (HTTP ${status}).`
          : null
    return { ok, status, data, error }
  }
  return {
    ok: false,
    status: 0,
    data: null,
    error: "Cloud bridge unavailable."
  }
}

export const parseAppTeamItem = (raw: unknown): AppTeamItem | null => {
  const rec = asRecord(raw)
  if (!rec) return null
  const id = str(rec, "id").trim()
  const name = str(rec, "name").trim()
  if (!id || !name) return null
  return {
    id,
    name,
    slug: str(rec, "slug"),
    description: str(rec, "description"),
    plan: str(rec, "plan", "free"),
    status: str(rec, "status", "active"),
    role: str(rec, "role", "member"),
    memberCount: num(rec, "memberCount", 1),
    projectCount: num(rec, "projectCount", 0),
    updatedAtMs: num(rec, "updatedAtMs", 0)
  }
}

export const parseAppInvitationItem = (raw: unknown): AppTeamInvitationItem | null => {
  const rec = asRecord(raw)
  if (!rec) return null
  const id = str(rec, "id").trim()
  if (!id) return null
  return {
    id,
    teamId: str(rec, "teamId"),
    teamName: str(rec, "teamName") || str(rec, "teamId") || "Team",
    email: str(rec, "email"),
    role: str(rec, "role", "member"),
    status: str(rec, "status", "pending"),
    createdAtMs: num(rec, "createdAtMs", 0)
  }
}

export const parseAppTeamMemberItem = (raw: unknown): AppTeamMemberItem | null => {
  const rec = asRecord(raw)
  if (!rec) return null
  const accountId = str(rec, "accountId").trim()
  if (!accountId) return null
  return {
    teamId: str(rec, "teamId"),
    accountId,
    role: str(rec, "role", "member"),
    email: typeof rec["email"] === "string" ? rec["email"] : null,
    displayName: typeof rec["displayName"] === "string" ? rec["displayName"] : null,
    joinedAtMs: num(rec, "joinedAtMs", 0)
  }
}

export const canManageAppTeamRole = (role: string): boolean =>
  role === "owner" || role === "admin"

export interface AppTeamsCallbacks<Msg> {
  readonly onRefresh: () => Msg
  readonly onSelectTab: (tab: "teams" | "members" | "invitations") => Msg
  readonly onSelectActiveTeam: (teamId: string | null) => Msg
  readonly onInspectTeam: (teamId: string) => Msg
  readonly onStartCreateTeam: () => Msg
  readonly onStartEditTeam: (teamId: string) => Msg
  readonly onCancelTeamForm: () => Msg
  readonly onChangeTeamName: (value: string) => Msg
  readonly onChangeTeamDescription: (value: string) => Msg
  readonly onChangeTeamPlan: (value: string) => Msg
  readonly onSubmitTeamForm: () => Msg
  readonly onArchiveTeam: (teamId: string) => Msg
  readonly onChangeInviteEmail: (value: string) => Msg
  readonly onChangeInviteRole: (value: string) => Msg
  readonly onSendInvite: () => Msg
  readonly onChangeMemberRole: (memberAccountId: string, role: string) => Msg
  readonly onRemoveMember: (memberAccountId: string) => Msg
  readonly onAcceptInvite: (inviteId: string) => Msg
  readonly onRevokeInvite: (inviteId: string) => Msg
}

export const renderAppTeamsPane = <Msg>(
  h: Html.H<Msg>,
  state: AppTeamsProjectsState,
  cb: AppTeamsCallbacks<Msg>
) => {
  const activeTeams = state.teams.filter((t) => t.status !== "archived")
  const inspectedTeam =
    activeTeams.find((t) => t.id === state.inspectedTeamId) ??
    activeTeams.find((t) => t.id === state.activeTeamId) ??
    activeTeams[0] ??
    null
  const canManageInspected = inspectedTeam ? canManageAppTeamRole(inspectedTeam.role) : false

  return h.div
    .key("app-teams-view")
    .class("oa-app-settings overflow-y-auto")
    .attrs({ "data-testid": "app-teams-view" })
    .children(
      h.div.class("oa-app-settings-inner flex flex-col gap-5").children(
        h.div.class("flex flex-wrap items-center justify-between gap-3").children(
          h.div.class("flex flex-col gap-1").children(
            h.h1.class("text-lg font-semibold text-primary tracking-tight").children("Teams"),
            h.p
              .class("text-xs text-tertiary")
              .children(
                "Organize projects, teammates, and shared agent workspaces across Desktop, Web, iOS, and Android."
              )
          ),
          h.div.class("flex items-center gap-2").children(
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              disabled: state.loading || state.busy,
              attrs: { "data-testid": "app-teams-refresh-btn" },
              onClick: cb.onRefresh(),
              children: [Icon(h, { name: "refresh", size: 12 }), h.span("Refresh")]
            }),
            Button(h, {
              size: "xs",
              variant: "solid",
              color: "primary",
              disabled: state.busy,
              attrs: { "data-testid": "app-teams-new-btn" },
              onClick: cb.onStartCreateTeam(),
              children: [Icon(h, { name: "plus", size: 12 }), h.span("New team")]
            })
          )
        ),

        state.error
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              title: "Team error",
              description: state.error
            })
          : null,
        state.notice
          ? Alert(h, {
              color: "success",
              variant: "soft",
              title: state.notice
            })
          : null,

        state.teamFormMode !== "none"
          ? h.section
              .key("app-team-form")
              .class("flex flex-col gap-3 rounded-lg border border-subtle bg-surface-elevated p-4")
              .attrs({ "data-testid": "app-team-form" })
              .children(
                h.div.class("flex items-center justify-between").children(
                  h.h2
                    .class("text-sm font-medium text-primary")
                    .children(state.teamFormMode === "create" ? "Create team" : "Edit team"),
                  Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    onClick: cb.onCancelTeamForm(),
                    children: "Cancel"
                  })
                ),
                h.div.class("flex flex-col gap-1").children(
                  h.span.class("text-xs text-secondary").children("Team name"),
                  Input(h, {
                    value: state.teamDraftName,
                    placeholder: "e.g. Core Engineering",
                    size: "sm",
                    testId: "app-team-name-input",
                    onInput: (v) => cb.onChangeTeamName(v)
                  })
                ),
                h.div.class("flex flex-col gap-1").children(
                  h.span.class("text-xs text-secondary").children("Description"),
                  Input(h, {
                    value: state.teamDraftDescription,
                    placeholder: "What this team builds together",
                    size: "sm",
                    testId: "app-team-desc-input",
                    onInput: (v) => cb.onChangeTeamDescription(v)
                  })
                ),
                h.div.class("flex flex-col gap-1").children(
                  h.span.class("text-xs text-secondary").children("Plan"),
                  Select(h, {
                    key: "app-team-plan-select",
                    props: {
                      value: state.teamDraftPlan,
                      items: [
                        { value: "free", label: "Free" },
                        { value: "pro", label: "Pro" },
                        { value: "enterprise", label: "Enterprise" }
                      ],
                      size: "sm",
                      variant: "outline",
                      ariaLabel: "Team plan",
                      testId: "app-team-plan-select"
                    },
                    onEmit: {
                      Picked: ({ value }) => cb.onChangeTeamPlan(value)
                    }
                  })
                ),
                h.div.class("flex items-center justify-end gap-2 pt-1").children(
                  Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    onClick: cb.onCancelTeamForm(),
                    children: "Cancel"
                  }),
                  Button(h, {
                    size: "xs",
                    variant: "solid",
                    color: "primary",
                    loading: state.busy,
                    disabled: state.busy || state.teamDraftName.trim().length === 0,
                    attrs: { "data-testid": "app-team-save-btn" },
                    onClick: cb.onSubmitTeamForm(),
                    children: state.teamFormMode === "create" ? "Create team" : "Save changes"
                  })
                )
              )
          : null,

        Tabs(h, {
          key: "app-teams-tabs",
          value: state.teamsTab,
          testId: "app-teams-tabs",
          onSelect: (v) =>
            cb.onSelectTab(
              v === "members" || v === "invitations" ? v : "teams"
            ),
          tabs: [
            {
              value: "teams",
              label: "Teams",
              icon: "users",
              badge: activeTeams.length,
              panel: () =>
                h.div.class("flex flex-col gap-2 pt-3").children(
                  Item(h, { variant: state.activeTeamId === null ? "muted" : "outline" })
                    .key("team-personal")
                    .children(
                      ItemContent(
                        h,
                        h.div.class("flex flex-col gap-0.5").children(
                          ItemTitle(
                            h,
                            h.div.class("flex items-center gap-1.5").children(
                              h.span("Personal workspace"),
                              state.activeTeamId === null
                                ? Badge(h, { color: "info", size: "sm", children: "Active" })
                                : null
                            )
                          ),
                          ItemDescription(
                            h,
                            "Private projects and sessions visible only to your account."
                          )
                        )
                      ),
                      ItemActions(
                        h,
                        Button(h, {
                          size: "xs",
                          variant: state.activeTeamId === null ? "soft" : "outline",
                          color: "secondary",
                          disabled: state.activeTeamId === null,
                          attrs: { "data-testid": "app-team-pick-personal" },
                          onClick: cb.onSelectActiveTeam(null),
                          children: state.activeTeamId === null ? "Selected" : "Switch"
                        })
                      )
                    ),
                  state.loading && activeTeams.length === 0
                    ? h.div
                        .class("flex items-center gap-2 py-6 text-xs text-tertiary")
                        .children(LoadingIndicator(h, { size: 14 }), h.span("Loading teams…"))
                    : activeTeams.length === 0
                      ? EmptyMessage(h, {
                          icon: "users",
                          title: "No teams yet",
                          description: "Create a team to collaborate on shared projects and threads."
                        })
                      : h.div.class("flex flex-col gap-2").children(
                          ...activeTeams.map((team) => {
                            const isActive = state.activeTeamId === team.id
                            const canManage = canManageAppTeamRole(team.role)
                            return Item(h, {
                              variant: isActive ? "muted" : "outline",
                              attrs: { "data-testid": `app-team-row-${team.id}` }
                            })
                              .key(`app-team-${team.id}`)
                              .children(
                                ItemContent(
                                  h,
                                  h.div.class("flex flex-col gap-0.5").children(
                                    ItemTitle(
                                      h,
                                      h.div.class("flex flex-wrap items-center gap-1.5").children(
                                        h.span(team.name),
                                        Badge(h, {
                                          color: "secondary",
                                          size: "sm",
                                          children: team.role
                                        }),
                                        isActive
                                          ? Badge(h, {
                                              color: "info",
                                              size: "sm",
                                              children: "Active"
                                            })
                                          : null
                                      )
                                    ),
                                    ItemDescription(
                                      h,
                                      [
                                        team.description ? `${team.description} · ` : "",
                                        `${team.memberCount} member${team.memberCount === 1 ? "" : "s"} · ${team.projectCount} project${team.projectCount === 1 ? "" : "s"}`
                                      ].join("")
                                    )
                                  )
                                ),
                                ItemActions(
                                  h,
                                  h.div.class("flex flex-wrap items-center gap-1.5").children(
                                    Button(h, {
                                      size: "xs",
                                      variant: isActive ? "soft" : "outline",
                                      color: "primary",
                                      disabled: isActive,
                                      attrs: { "data-testid": `app-team-switch-${team.id}` },
                                      onClick: cb.onSelectActiveTeam(team.id),
                                      children: isActive ? "Active" : "Switch"
                                    }),
                                    Button(h, {
                                      size: "xs",
                                      variant: "ghost",
                                      color: "secondary",
                                      attrs: { "data-testid": `app-team-members-${team.id}` },
                                      onClick: cb.onInspectTeam(team.id),
                                      children: "Members"
                                    }),
                                    canManage
                                      ? Button(h, {
                                          size: "xs",
                                          variant: "ghost",
                                          color: "secondary",
                                          onClick: cb.onStartEditTeam(team.id),
                                          children: "Edit"
                                        })
                                      : null,
                                    team.role === "owner"
                                      ? Button(h, {
                                          size: "xs",
                                          variant: "ghost",
                                          color: "danger",
                                          disabled: state.busy,
                                          onClick: cb.onArchiveTeam(team.id),
                                          children: "Archive"
                                        })
                                      : null
                                  )
                                )
                              )
                          })
                        )
                )
            },
            {
              value: "members",
              label: "Members",
              icon: "user-plus",
              badge:
                state.teamDetails && inspectedTeam && state.teamDetails.teamId === inspectedTeam.id
                  ? state.teamDetails.members.length
                  : undefined,
              panel: () =>
                h.div.class("flex flex-col gap-3 pt-3").children(
                  activeTeams.length === 0 || !inspectedTeam
                    ? EmptyMessage(h, {
                        icon: "users",
                        title: "Select or create a team",
                        description: "Team members and role controls appear here once you have a team."
                      })
                    : h.div.class("flex flex-col gap-3").children(
                        h.div.class("flex items-center justify-between gap-2").children(
                          h.span.class("text-xs font-medium text-secondary").children("Inspecting team"),
                          Select(h, {
                            key: "app-members-team-select",
                            props: {
                              value: inspectedTeam.id,
                              items: activeTeams.map((t) => ({ value: t.id, label: t.name })),
                              size: "xs",
                              variant: "outline",
                              ariaLabel: "Team to inspect"
                            },
                            onEmit: {
                              Picked: ({ value }) => cb.onInspectTeam(value)
                            }
                          })
                        ),
                        canManageInspected
                          ? h.div
                              .class("flex flex-wrap items-center gap-2 rounded-lg border border-subtle bg-surface-elevated p-3")
                              .children(
                                h.div.class("min-w-[180px] flex-1").children(
                                  Input(h, {
                                    value: state.teamInviteEmail,
                                    type: "email",
                                    placeholder: "teammate@company.com",
                                    size: "sm",
                                    testId: "app-team-invite-email",
                                    onInput: (v) => cb.onChangeInviteEmail(v)
                                  })
                                ),
                                Select(h, {
                                  key: "app-team-invite-role",
                                  props: {
                                    value: state.teamInviteRole,
                                    items: [
                                      { value: "member", label: "Member" },
                                      { value: "admin", label: "Admin" },
                                      { value: "viewer", label: "Viewer" }
                                    ],
                                    size: "sm",
                                    variant: "outline",
                                    ariaLabel: "Invite role"
                                  },
                                  onEmit: {
                                    Picked: ({ value }) => cb.onChangeInviteRole(value)
                                  }
                                }),
                                Button(h, {
                                  size: "sm",
                                  variant: "solid",
                                  color: "primary",
                                  loading: state.busy,
                                  disabled: state.busy || !state.teamInviteEmail.includes("@"),
                                  attrs: { "data-testid": "app-team-invite-send" },
                                  onClick: cb.onSendInvite(),
                                  children: "Invite"
                                })
                              )
                          : null,
                        state.teamDetails === null || state.teamDetails.teamId !== inspectedTeam.id
                          ? h.div
                              .class("flex items-center gap-2 py-4 text-xs text-tertiary")
                              .children(LoadingIndicator(h, { size: 14 }), h.span("Loading members…"))
                          : h.div.class("flex flex-col gap-2").children(
                              ...state.teamDetails.members.map((member) =>
                                Item(h, { variant: "outline" })
                                  .key(`member-${member.accountId}`)
                                  .children(
                                    ItemContent(
                                      h,
                                      h.div.class("flex flex-col gap-0.5").children(
                                        ItemTitle(
                                          h,
                                          h.div.class("flex items-center gap-1.5").children(
                                            h.span(
                                              member.displayName ||
                                                member.email ||
                                                member.accountId
                                            ),
                                            Badge(h, {
                                              color: "secondary",
                                              size: "sm",
                                              children: member.role
                                            })
                                          )
                                        ),
                                        member.email
                                          ? ItemDescription(h, member.email)
                                          : null
                                      )
                                    ),
                                    canManageInspected && member.role !== "owner"
                                      ? ItemActions(
                                          h,
                                          h.div.class("flex items-center gap-1.5").children(
                                            Select(h, {
                                              key: `role-${member.accountId}`,
                                              props: {
                                                value: member.role,
                                                items: [
                                                  { value: "admin", label: "Admin" },
                                                  { value: "member", label: "Member" },
                                                  { value: "viewer", label: "Viewer" }
                                                ],
                                                size: "xs",
                                                variant: "outline",
                                                ariaLabel: "Member role"
                                              },
                                              onEmit: {
                                                Picked: ({ value }) =>
                                                  cb.onChangeMemberRole(member.accountId, value)
                                              }
                                            }),
                                            Button(h, {
                                              size: "xs",
                                              variant: "ghost",
                                              color: "danger",
                                              disabled: state.busy,
                                              onClick: cb.onRemoveMember(member.accountId),
                                              children: "Remove"
                                            })
                                          )
                                        )
                                      : null
                                  )
                              ),
                              ...(state.teamDetails.invitations.length > 0
                                ? [
                                    h.div
                                      .key("sent-invites-heading")
                                      .class("pt-2 text-xs font-medium text-tertiary")
                                      .children("Pending team invitations"),
                                    ...state.teamDetails.invitations.map((inv) =>
                                      Item(h, { variant: "outline" })
                                        .key(`sent-inv-${inv.id}`)
                                        .children(
                                          ItemContent(
                                            h,
                                            h.div.class("flex flex-col gap-0.5").children(
                                              ItemTitle(h, inv.email),
                                              ItemDescription(
                                                h,
                                                `Role: ${inv.role} · ${inv.status}`
                                              )
                                            )
                                          ),
                                          canManageInspected
                                            ? ItemActions(
                                                h,
                                                Button(h, {
                                                  size: "xs",
                                                  variant: "ghost",
                                                  color: "danger",
                                                  disabled: state.busy,
                                                  onClick: cb.onRevokeInvite(inv.id),
                                                  children: "Revoke"
                                                })
                                              )
                                            : null
                                        )
                                    )
                                  ]
                                : [])
                            )
                      )
                )
            },
            {
              value: "invitations",
              label: "Invitations",
              icon: "inbox",
              badge:
                state.pendingInvitations.length > 0
                  ? state.pendingInvitations.length
                  : undefined,
              panel: () =>
                h.div.class("flex flex-col gap-2 pt-3").children(
                  state.pendingInvitations.length === 0
                    ? EmptyMessage(h, {
                        icon: "inbox",
                        title: "No pending invitations",
                        description: "Team invitations sent to your email address will appear here."
                      })
                    : h.div.class("flex flex-col gap-2").children(
                        ...state.pendingInvitations.map((inv) =>
                          Item(h, { variant: "outline" })
                            .key(`pending-inv-${inv.id}`)
                            .children(
                              ItemContent(
                                h,
                                h.div.class("flex flex-col gap-0.5").children(
                                  ItemTitle(h, inv.teamName),
                                  ItemDescription(
                                    h,
                                    `Invited as ${inv.role} (${inv.email})`
                                  )
                                )
                              ),
                              ItemActions(
                                h,
                                Button(h, {
                                  size: "xs",
                                  variant: "solid",
                                  color: "primary",
                                  disabled: state.busy,
                                  attrs: { "data-testid": `app-accept-invite-${inv.id}` },
                                  onClick: cb.onAcceptInvite(inv.id),
                                  children: "Accept"
                                })
                              )
                            )
                        )
                      )
                )
            }
          ]
        })
      )
    )
}
