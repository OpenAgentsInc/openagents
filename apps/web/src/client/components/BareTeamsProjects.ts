import type { Html } from "effect/ui/html"
import { Schema } from "effect"
import { parseRepoSpec } from "@openagentsinc/shared/environments.ts"
import { Alert } from "@openagentsinc/ui/primitives"
import { Badge } from "@openagentsinc/ui/primitives"
import { Button } from "@openagentsinc/ui/primitives"
import { EmptyMessage } from "@openagentsinc/ui/primitives"
import { Icon } from "@openagentsinc/ui/icons"
import { LoadingIndicator } from "@openagentsinc/ui/primitives"
import { Input } from "@openagentsinc/ui/primitives"
import { Select } from "@openagentsinc/ui/primitives"
import { Switch } from "@openagentsinc/ui/primitives"
import { Tabs } from "@openagentsinc/ui/primitives"
import { Textarea } from "@openagentsinc/ui/primitives"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle
} from "@openagentsinc/ui/ai"

export const BARE_PERSONAL_TEAM_VALUE = "__personal__"

export const BareTeamItem = Schema.Struct({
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
export type BareTeamItem = typeof BareTeamItem.Type

export const BareTeamMemberItem = Schema.Struct({
  teamId: Schema.String,
  accountId: Schema.String,
  role: Schema.String,
  email: Schema.NullOr(Schema.String),
  displayName: Schema.NullOr(Schema.String),
  joinedAtMs: Schema.Number
})
export type BareTeamMemberItem = typeof BareTeamMemberItem.Type

export const BareTeamInvitationItem = Schema.Struct({
  id: Schema.String,
  teamId: Schema.String,
  teamName: Schema.String,
  email: Schema.String,
  role: Schema.String,
  status: Schema.String,
  createdAtMs: Schema.Number
})
export type BareTeamInvitationItem = typeof BareTeamInvitationItem.Type

export const BareTeamDetails = Schema.Struct({
  teamId: Schema.String,
  members: Schema.Array(BareTeamMemberItem),
  invitations: Schema.Array(BareTeamInvitationItem)
})
export type BareTeamDetails = typeof BareTeamDetails.Type

export const BareProjectItem = Schema.Struct({
  id: Schema.String,
  teamId: Schema.NullOr(Schema.String),
  name: Schema.String,
  description: Schema.String,
  goal: Schema.String,
  instructions: Schema.String,
  repos: Schema.Array(Schema.String),
  visibility: Schema.String,
  pinned: Schema.Boolean,
  archived: Schema.Boolean,
  coordinatorConversationId: Schema.NullOr(Schema.String),
  updatedAtMs: Schema.Number
})
export type BareProjectItem = typeof BareProjectItem.Type

export const BareProjectThreadItem = Schema.Struct({
  conversationId: Schema.String,
  title: Schema.String,
  status: Schema.String,
  triageState: Schema.String,
  branchName: Schema.String,
  model: Schema.String,
  pendingQuestion: Schema.String,
  updatedAtMs: Schema.Number
})
export type BareProjectThreadItem = typeof BareProjectThreadItem.Type

export const BareProjectWorkspaceData = Schema.Struct({
  project: BareProjectItem,
  coordinatorConversationId: Schema.String,
  threads: Schema.Array(BareProjectThreadItem),
  totalThreads: Schema.Number,
  workingThreads: Schema.Number,
  waitingThreads: Schema.Number,
  reviewThreads: Schema.Number
})
export type BareProjectWorkspaceData = typeof BareProjectWorkspaceData.Type

export const BareWorkspaceView = Schema.Literals([
  "chat",
  "settings", "environments",
  "teams",
  "projects",
  "project",
  "voice"
])
export type BareWorkspaceView = typeof BareWorkspaceView.Type

export const BareTeamsProjectsState = Schema.Struct({
  loaded: Schema.Boolean,
  loading: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String),
  activeTeamId: Schema.NullOr(Schema.String),
  activeProjectId: Schema.NullOr(Schema.String),
  teams: Schema.Array(BareTeamItem),
  pendingInvitations: Schema.Array(BareTeamInvitationItem),
  projects: Schema.Array(BareProjectItem),
  cachedRepos: Schema.Array(Schema.String),
  projectsCollapsed: Schema.Boolean,

  // Teams view state
  teamsTab: Schema.Literals(["teams", "members", "invitations"]),
  inspectedTeamId: Schema.NullOr(Schema.String),
  teamDetails: Schema.NullOr(BareTeamDetails),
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

  // Project workspace view state
  workspaceTab: Schema.Literals(["coordinator", "threads", "settings"]),
  workspaceLoading: Schema.Boolean,
  workspace: Schema.NullOr(BareProjectWorkspaceData),
  coordinatorDraft: Schema.String,
  coordinatorReply: Schema.NullOr(Schema.String),
  threadDraftTitle: Schema.String,
  threadDraftPrompt: Schema.String
})
export type BareTeamsProjectsState = typeof BareTeamsProjectsState.Type

export const INITIAL_BARE_TEAMS_PROJECTS_STATE: BareTeamsProjectsState = {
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

  workspaceTab: "coordinator",
  workspaceLoading: false,
  workspace: null,
  coordinatorDraft: "",
  coordinatorReply: null,
  threadDraftTitle: "",
  threadDraftPrompt: ""
}

export interface BareCloudApiReply {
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

const bool = (rec: Record<string, unknown>, key: string, fallback = false): boolean =>
  typeof rec[key] === "boolean" ? (rec[key] as boolean) : fallback

export const callBareCloudApi = async (
  invokeRpc: <T = Record<string, unknown>>(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs?: number
  ) => Promise<T | null>,
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  body?: Record<string, unknown>
): Promise<BareCloudApiReply> => {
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

export const parseBareTeamItem = (raw: unknown): BareTeamItem | null => {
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

export const parseBareInvitationItem = (raw: unknown): BareTeamInvitationItem | null => {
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

export const parseBareTeamMemberItem = (raw: unknown): BareTeamMemberItem | null => {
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

export const parseBareProjectItem = (raw: unknown): BareProjectItem | null => {
  const rec = asRecord(raw)
  if (!rec) return null
  const id = (str(rec, "id") || str(rec, "projectId")).trim()
  const name = str(rec, "name").trim()
  if (!id || !name) return null
  const repos: Array<string> = []
  if (Array.isArray(rec["repos"])) {
    for (const item of rec["repos"]) {
      if (typeof item === "string" && item.trim().length > 0) {
        repos.push(item.trim())
      } else {
        const repoRec = asRecord(item)
        const slug = repoRec ? (str(repoRec, "slug") || str(repoRec, "repo")).trim() : ""
        if (slug.length > 0) repos.push(slug)
      }
    }
  }
  const ghRepo = str(rec, "githubRepo").trim()
  if (repos.length === 0 && ghRepo.length > 0) {
    repos.push(ghRepo)
  }
  const rawTeamId = rec["teamId"]
  const teamId =
    typeof rawTeamId === "string" && rawTeamId.trim().length > 0 ? rawTeamId.trim() : null
  const rawCoord = rec["coordinatorConversationId"]
  const coordinatorConversationId =
    typeof rawCoord === "string" && rawCoord.trim().length > 0 ? rawCoord.trim() : null
  return {
    id,
    teamId,
    name,
    description: str(rec, "description"),
    goal: str(rec, "goal"),
    instructions: str(rec, "instructions"),
    repos,
    visibility: str(rec, "visibility", teamId ? "team" : "private"),
    pinned: bool(rec, "pinned", false),
    archived: bool(rec, "archived", false),
    coordinatorConversationId,
    updatedAtMs: num(rec, "updatedAtMs", 0) || num(rec, "updatedMs", 0)
  }
}

export const parseBareProjectThreadItem = (raw: unknown): BareProjectThreadItem | null => {
  const rec = asRecord(raw)
  if (!rec) return null
  const conversationId = (
    str(rec, "conversationId") ||
    str(rec, "externalId") ||
    str(rec, "id")
  ).trim()
  if (!conversationId) return null
  return {
    conversationId,
    title: str(rec, "title") || "Project thread",
    status: str(rec, "status", "idle"),
    triageState: str(rec, "triageState", "idle"),
    branchName: str(rec, "branchName"),
    model: str(rec, "model"),
    pendingQuestion: str(rec, "pendingQuestion"),
    updatedAtMs: num(rec, "updatedAtMs", 0) || num(rec, "updatedMs", 0)
  }
}

export const parseBareProjectWorkspace = (raw: unknown): BareProjectWorkspaceData | null => {
  const rec = asRecord(raw)
  if (!rec) return null
  const ws = asRecord(rec["workspace"]) ?? rec
  const project = parseBareProjectItem(ws["project"])
  if (!project) return null
  const threads = Array.isArray(ws["threads"])
    ? ws["threads"]
        .map(parseBareProjectThreadItem)
        .filter((t): t is BareProjectThreadItem => t !== null)
    : []
  const usage = asRecord(ws["usage"])
  const workingCount = threads.filter(
    (t) => t.triageState === "working" || t.status === "running"
  ).length
  const waitingCount = threads.filter((t) => t.triageState === "waiting_for_user").length
  const reviewCount = threads.filter((t) => t.triageState === "needs_review").length
  return {
    project,
    coordinatorConversationId:
      str(ws, "coordinatorConversationId").trim() || project.coordinatorConversationId || "",
    threads,
    totalThreads: usage ? num(usage, "totalThreads", threads.length) : threads.length,
    workingThreads: usage ? num(usage, "workingThreads", workingCount) : workingCount,
    waitingThreads: usage ? num(usage, "waitingThreads", waitingCount) : waitingCount,
    reviewThreads: usage ? num(usage, "reviewThreads", reviewCount) : reviewCount
  }
}

export const normalizeRepoSlug = (raw: string): string | null => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  const parsed = parseRepoSpec(trimmed)
  return parsed ? parsed.slug : null
}

const formatRelativeTime = (tsMs: number): string => {
  if (!tsMs || tsMs < 1_700_000_000_000) return ""
  const diffMs = Math.max(0, Date.now() - tsMs)
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return "just now"
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  const days = Math.floor(hrs / 24)
  return `${days}d ago`
}

export const canManageBareTeamRole = (role: string): boolean =>
  role === "owner" || role === "admin"

export interface BareTeamsCallbacks<Msg> {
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

export const renderBareTeamsPane = <Msg>(
  h: Html.H<Msg>,
  state: BareTeamsProjectsState,
  cb: BareTeamsCallbacks<Msg>
) => {
  const activeTeams = state.teams.filter((t) => t.status !== "archived")
  const inspectedTeam =
    activeTeams.find((t) => t.id === state.inspectedTeamId) ??
    activeTeams.find((t) => t.id === state.activeTeamId) ??
    activeTeams[0] ??
    null
  const canManageInspected = inspectedTeam ? canManageBareTeamRole(inspectedTeam.role) : false

  return h.div
    .key("bare-teams-view")
    .class("oa-bare-settings overflow-y-auto")
    .attrs({ "data-testid": "bare-teams-view" })
    .children(
      h.div.class("oa-bare-settings-inner flex flex-col gap-5").children(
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
              attrs: { "data-testid": "bare-teams-refresh-btn" },
              onClick: cb.onRefresh(),
              children: [Icon(h, { name: "refresh", size: 12 }), h.span("Refresh")]
            }),
            Button(h, {
              size: "xs",
              variant: "solid",
              color: "primary",
              disabled: state.busy,
              attrs: { "data-testid": "bare-teams-new-btn" },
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
              .key("bare-team-form")
              .class("flex flex-col gap-3 rounded-lg border border-subtle bg-surface-elevated p-4")
              .attrs({ "data-testid": "bare-team-form" })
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
                    testId: "bare-team-name-input",
                    onInput: (v) => cb.onChangeTeamName(v)
                  })
                ),
                h.div.class("flex flex-col gap-1").children(
                  h.span.class("text-xs text-secondary").children("Description"),
                  Input(h, {
                    value: state.teamDraftDescription,
                    placeholder: "What this team builds together",
                    size: "sm",
                    testId: "bare-team-desc-input",
                    onInput: (v) => cb.onChangeTeamDescription(v)
                  })
                ),
                h.div.class("flex flex-col gap-1").children(
                  h.span.class("text-xs text-secondary").children("Plan"),
                  Select(h, {
                    key: "bare-team-plan-select",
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
                      testId: "bare-team-plan-select"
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
                    attrs: { "data-testid": "bare-team-save-btn" },
                    onClick: cb.onSubmitTeamForm(),
                    children: state.teamFormMode === "create" ? "Create team" : "Save changes"
                  })
                )
              )
          : null,

        Tabs(h, {
          key: "bare-teams-tabs",
          value: state.teamsTab,
          testId: "bare-teams-tabs",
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
                          attrs: { "data-testid": "bare-team-pick-personal" },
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
                            const canManage = canManageBareTeamRole(team.role)
                            return Item(h, {
                              variant: isActive ? "muted" : "outline",
                              attrs: { "data-testid": `bare-team-row-${team.id}` }
                            })
                              .key(`bare-team-${team.id}`)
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
                                      attrs: { "data-testid": `bare-team-switch-${team.id}` },
                                      onClick: cb.onSelectActiveTeam(team.id),
                                      children: isActive ? "Active" : "Switch"
                                    }),
                                    Button(h, {
                                      size: "xs",
                                      variant: "ghost",
                                      color: "secondary",
                                      attrs: { "data-testid": `bare-team-members-${team.id}` },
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
                            key: "bare-members-team-select",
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
                                    testId: "bare-team-invite-email",
                                    onInput: (v) => cb.onChangeInviteEmail(v)
                                  })
                                ),
                                Select(h, {
                                  key: "bare-team-invite-role",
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
                                  attrs: { "data-testid": "bare-team-invite-send" },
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
                                  attrs: { "data-testid": `bare-accept-invite-${inv.id}` },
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

export interface BareProjectsCallbacks<Msg> {
  readonly onRefresh: () => Msg
  readonly onOpenTeams: () => Msg
  readonly onSearchChange: (value: string) => Msg
  readonly onToggleShowArchived: (checked: boolean) => Msg
  readonly onOpenProject: (projectId: string) => Msg
  readonly onStartNewProject: () => Msg
  readonly onStartEditProject: (projectId: string) => Msg
  readonly onCancelProjectForm: () => Msg
  readonly onChangeName: (value: string) => Msg
  readonly onChangeGoal: (value: string) => Msg
  readonly onChangeDescription: (value: string) => Msg
  readonly onChangeInstructions: (value: string) => Msg
  readonly onChangeRepoInput: (value: string) => Msg
  readonly onAddRepo: () => Msg
  readonly onQuickAddRepo: (slug: string) => Msg
  readonly onRemoveRepo: (slug: string) => Msg
  readonly onChangeVisibility: (value: string) => Msg
  readonly onTogglePinned: (checked: boolean) => Msg
  readonly onSaveProject: () => Msg
  readonly onToggleArchiveProject: (projectId: string, archived: boolean) => Msg
  readonly onDeleteProject: (projectId: string) => Msg
}

const renderProjectFormFields = <Msg>(
  h: Html.H<Msg>,
  state: BareTeamsProjectsState,
  cb: Pick<
    BareProjectsCallbacks<Msg>,
    | "onChangeName"
    | "onChangeGoal"
    | "onChangeDescription"
    | "onChangeInstructions"
    | "onChangeRepoInput"
    | "onAddRepo"
    | "onQuickAddRepo"
    | "onRemoveRepo"
    | "onChangeVisibility"
    | "onTogglePinned"
    | "onSaveProject"
    | "onCancelProjectForm"
  >,
  opts: { readonly submitLabel: string; readonly showCancel: boolean }
) => {
  const quickRepos = state.cachedRepos
    .filter((r) => !state.projectDraftRepos.includes(r))
    .slice(0, 6)
  return h.div.class("flex flex-col gap-3").children(
    h.div.class("flex flex-col gap-1").children(
      h.span.class("text-xs text-secondary").children("Project name"),
      Input(h, {
        value: state.projectDraftName,
        placeholder: "e.g. Core Product",
        size: "sm",
        testId: "bare-project-name-input",
        onInput: (v) => cb.onChangeName(v)
      })
    ),
    h.div.class("flex flex-col gap-1").children(
      h.span.class("text-xs text-secondary").children("Goal"),
      Input(h, {
        value: state.projectDraftGoal,
        placeholder: "Primary objective for the project coordinator and threads",
        size: "sm",
        testId: "bare-project-goal-input",
        onInput: (v) => cb.onChangeGoal(v)
      })
    ),
    h.div.class("flex flex-col gap-1").children(
      h.span.class("text-xs text-secondary").children("Description"),
      Input(h, {
        value: state.projectDraftDescription,
        placeholder: "Short summary shown in Projects list",
        size: "sm",
        onInput: (v) => cb.onChangeDescription(v)
      })
    ),
    h.div.class("flex flex-col gap-1.5").children(
      h.span.class("text-xs text-secondary").children("Linked GitHub repositories"),
      h.div.class("flex items-center gap-2").children(
        h.div.class("flex-1").children(
          Input(h, {
            value: state.projectRepoInput,
            placeholder: "owner/repo",
            size: "sm",
            testId: "bare-project-repo-input",
            onInput: (v) => cb.onChangeRepoInput(v),
            onKeyDown: (ev) => (ev.key === "Enter" ? cb.onAddRepo() : undefined)
          })
        ),
        Button(h, {
          size: "sm",
          variant: "outline",
          color: "secondary",
          disabled: state.projectRepoInput.trim().length === 0,
          onClick: cb.onAddRepo(),
          children: "Add repo"
        })
      ),
      state.projectDraftRepos.length > 0
        ? h.div.class("flex flex-wrap gap-1.5 pt-1").children(
            ...state.projectDraftRepos.map((repo) =>
              h.span
                .key(`repo-chip-${repo}`)
                .class("inline-flex items-center gap-1 rounded border border-subtle bg-surface px-2 py-0.5 text-xs font-mono text-secondary")
                .children(
                  h.span(repo),
                  Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    onClick: cb.onRemoveRepo(repo),
                    children: Icon(h, { name: "x", size: 11 })
                  })
                )
            )
          )
        : null,
      quickRepos.length > 0
        ? h.div.class("flex flex-wrap items-center gap-1.5 pt-0.5").children(
            h.span.class("text-[11px] text-tertiary").children("Quick add:"),
            ...quickRepos.map((slug) =>
              Button(h, {
                key: `quick-repo-${slug}`,
                size: "xs",
                variant: "ghost",
                color: "secondary",
                onClick: cb.onQuickAddRepo(slug),
                children: `+ ${slug}`
              })
            )
          )
        : null
    ),
    h.div.class("flex flex-col gap-1").children(
      h.span.class("text-xs text-secondary").children("Project instructions"),
      Textarea(h, {
        value: state.projectDraftInstructions,
        placeholder: "Coding conventions, architecture constraints, or test commands injected into threads…",
        rows: 3,
        size: "sm",
        onInput: (v) => cb.onChangeInstructions(v)
      })
    ),
    h.div.class("flex flex-wrap items-center justify-between gap-3 pt-1").children(
      h.div.class("flex items-center gap-3").children(
        Select(h, {
          key: "bare-project-visibility-select",
          props: {
            value: state.projectDraftVisibility,
            items: [
              { value: "team", label: "Team visible" },
              { value: "private", label: "Private" },
              { value: "public", label: "Public" }
            ],
            size: "xs",
            variant: "outline",
            ariaLabel: "Project visibility"
          },
          onEmit: {
            Picked: ({ value }) => cb.onChangeVisibility(value)
          }
        }),
        Switch(h, {
          checked: state.projectDraftPinned,
          label: "Pin in sidebar",
          onCheckedChange: (checked) => cb.onTogglePinned(checked)
        })
      ),
      h.div.class("flex items-center gap-2").children(
        opts.showCancel
          ? Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              onClick: cb.onCancelProjectForm(),
              children: "Cancel"
            })
          : null,
        Button(h, {
          size: "xs",
          variant: "solid",
          color: "primary",
          loading: state.busy,
          disabled: state.busy || state.projectDraftName.trim().length === 0,
          attrs: { "data-testid": "bare-project-save-btn" },
          onClick: cb.onSaveProject(),
          children: opts.submitLabel
        })
      )
    )
  )
}

export const renderBareProjectsPane = <Msg>(
  h: Html.H<Msg>,
  state: BareTeamsProjectsState,
  cb: BareProjectsCallbacks<Msg>
) => {
  const activeTeam = state.activeTeamId
    ? state.teams.find((t) => t.id === state.activeTeamId) ?? null
    : null
  const needle = state.projectSearch.trim().toLowerCase()
  const filtered = state.projects
    .filter((p) => (state.showArchivedProjects ? true : !p.archived))
    .filter((p) => {
      if (!needle) return true
      return (
        p.name.toLowerCase().includes(needle) ||
        p.goal.toLowerCase().includes(needle) ||
        p.description.toLowerCase().includes(needle) ||
        p.repos.some((r) => r.toLowerCase().includes(needle))
      )
    })
    .sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
      return b.updatedAtMs - a.updatedAtMs
    })

  return h.div
    .key("bare-projects-view")
    .class("oa-bare-settings overflow-y-auto")
    .attrs({ "data-testid": "bare-projects-view" })
    .children(
      h.div.class("oa-bare-settings-inner flex flex-col gap-5").children(
        h.div.class("flex flex-wrap items-center justify-between gap-3").children(
          h.div.class("flex flex-col gap-1").children(
            h.div.class("flex items-center gap-2").children(
              h.h1.class("text-lg font-semibold text-primary tracking-tight").children("Projects"),
              Badge(h, {
                color: "secondary",
                size: "sm",
                children: activeTeam ? activeTeam.name : "Personal"
              })
            ),
            h.p
              .class("text-xs text-tertiary")
              .children("Group repos, instructions, coordinator chats, and threads by project.")
          ),
          h.div.class("flex items-center gap-2").children(
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              onClick: cb.onOpenTeams(),
              children: [Icon(h, { name: "users", size: 12 }), h.span("Teams")]
            }),
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              disabled: state.loading || state.busy,
              onClick: cb.onRefresh(),
              children: [Icon(h, { name: "refresh", size: 12 }), h.span("Refresh")]
            }),
            Button(h, {
              size: "xs",
              variant: "solid",
              color: "primary",
              disabled: state.busy,
              attrs: { "data-testid": "bare-projects-new-btn" },
              onClick: cb.onStartNewProject(),
              children: [Icon(h, { name: "plus", size: 12 }), h.span("New project")]
            })
          )
        ),

        state.error
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              title: "Project error",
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

        state.projectFormMode !== "none"
          ? h.section
              .key("bare-project-form")
              .class("flex flex-col gap-3 rounded-lg border border-subtle bg-surface-elevated p-4")
              .attrs({ "data-testid": "bare-project-form" })
              .children(
                h.div.class("flex items-center justify-between").children(
                  h.h2
                    .class("text-sm font-medium text-primary")
                    .children(
                      state.projectFormMode === "create"
                        ? `New project in ${activeTeam ? activeTeam.name : "Personal"}`
                        : "Edit project"
                    ),
                  Button(h, {
                    size: "xs",
                    variant: "ghost",
                    color: "secondary",
                    onClick: cb.onCancelProjectForm(),
                    children: "Cancel"
                  })
                ),
                renderProjectFormFields(h, state, cb, {
                  submitLabel:
                    state.projectFormMode === "create" ? "Create project" : "Save project",
                  showCancel: true
                })
              )
          : null,

        h.div.class("flex flex-wrap items-center justify-between gap-2").children(
          h.div.class("min-w-[200px] flex-1").children(
            Input(h, {
              value: state.projectSearch,
              placeholder: "Filter projects by name, goal, or repo…",
              size: "sm",
              testId: "bare-projects-search-input",
              onInput: (v) => cb.onSearchChange(v)
            })
          ),
          Switch(h, {
            checked: state.showArchivedProjects,
            label: "Show archived",
            onCheckedChange: (checked) => cb.onToggleShowArchived(checked)
          })
        ),

        state.loading && filtered.length === 0
          ? h.div
              .class("flex items-center gap-2 py-6 text-xs text-tertiary")
              .children(LoadingIndicator(h, { size: 14 }), h.span("Loading projects…"))
          : filtered.length === 0
            ? EmptyMessage(h, {
                icon: "briefcase",
                title: needle ? "No matching projects" : "No projects yet",
                description: needle
                  ? "Try clearing your search filter."
                  : `Create a project in ${activeTeam ? activeTeam.name : "Personal"} to organize threads and repos.`
              })
            : h.div.class("flex flex-col gap-2").children(
                ...filtered.map((project) =>
                  Item(h, {
                    variant: "outline",
                    attrs: { "data-testid": `bare-project-row-${project.id}` }
                  })
                    .key(`bare-project-${project.id}`)
                    .children(
                      ItemContent(
                        h,
                        h.div.class("flex flex-col gap-0.5").children(
                          ItemTitle(
                            h,
                            h.div.class("flex flex-wrap items-center gap-1.5").children(
                              h.span(project.name),
                              project.pinned
                                ? Badge(h, { color: "info", size: "sm", children: "Pinned" })
                                : null,
                              project.archived
                                ? Badge(h, { color: "secondary", size: "sm", children: "Archived" })
                                : null,
                              Badge(h, {
                                color: "secondary",
                                size: "sm",
                                children: project.visibility
                              })
                            )
                          ),
                          ItemDescription(
                            h,
                            [
                              project.goal || project.description || "No goal set yet.",
                              project.repos.length > 0 ? ` · ${project.repos.join(", ")}` : ""
                            ].join("")
                          )
                        )
                      ),
                      ItemActions(
                        h,
                        h.div.class("flex flex-wrap items-center gap-1.5").children(
                          Button(h, {
                            size: "xs",
                            variant: "solid",
                            color: "primary",
                            attrs: { "data-testid": `bare-project-open-${project.id}` },
                            onClick: cb.onOpenProject(project.id),
                            children: "Open"
                          }),
                          Button(h, {
                            size: "xs",
                            variant: "ghost",
                            color: "secondary",
                            onClick: cb.onStartEditProject(project.id),
                            children: "Edit"
                          }),
                          Button(h, {
                            size: "xs",
                            variant: "ghost",
                            color: "secondary",
                            disabled: state.busy,
                            onClick: cb.onToggleArchiveProject(project.id, !project.archived),
                            children: project.archived ? "Restore" : "Archive"
                          }),
                          Button(h, {
                            size: "xs",
                            variant: "ghost",
                            color: "danger",
                            disabled: state.busy,
                            onClick: cb.onDeleteProject(project.id),
                            children: "Delete"
                          })
                        )
                      )
                    )
                )
              )
      )
    )
}

export interface BareProjectWorkspaceCallbacks<Msg>
  extends Pick<
    BareProjectsCallbacks<Msg>,
    | "onChangeName"
    | "onChangeGoal"
    | "onChangeDescription"
    | "onChangeInstructions"
    | "onChangeRepoInput"
    | "onAddRepo"
    | "onQuickAddRepo"
    | "onRemoveRepo"
    | "onChangeVisibility"
    | "onTogglePinned"
    | "onSaveProject"
    | "onCancelProjectForm"
    | "onToggleArchiveProject"
    | "onDeleteProject"
  > {
  readonly onBackToProjects: () => Msg
  readonly onRefreshWorkspace: () => Msg
  readonly onSelectTab: (tab: "coordinator" | "threads" | "settings") => Msg
  readonly onOpenConversation: (conversationId: string) => Msg
  readonly onChangeCoordinatorDraft: (value: string) => Msg
  readonly onSendCoordinatorMessage: () => Msg
  readonly onChangeThreadTitle: (value: string) => Msg
  readonly onChangeThreadPrompt: (value: string) => Msg
  readonly onSpawnThread: () => Msg
}

export const renderBareProjectWorkspacePane = <Msg>(
  h: Html.H<Msg>,
  state: BareTeamsProjectsState,
  cb: BareProjectWorkspaceCallbacks<Msg>
) => {
  const ws = state.workspace
  const fallbackProject = state.activeProjectId
    ? state.projects.find((p) => p.id === state.activeProjectId) ?? null
    : null
  const project = ws?.project ?? fallbackProject

  if (!project) {
    return h.div
      .key("bare-project-ws-empty")
      .class("oa-bare-settings overflow-y-auto")
      .children(
        h.div.class("oa-bare-settings-inner flex flex-col gap-4").children(
          state.workspaceLoading
            ? h.div
                .class("flex items-center gap-2 py-8 text-xs text-tertiary")
                .children(LoadingIndicator(h, { size: 16 }), h.span("Loading project workspace…"))
            : EmptyMessage(h, {
                icon: "briefcase",
                title: "Project not found",
                description: "Choose a project from the sidebar or Projects list."
              }),
          Button(h, {
            size: "xs",
            variant: "outline",
            color: "secondary",
            onClick: cb.onBackToProjects(),
            children: "Back to Projects"
          })
        )
      )
  }

  const teamName = project.teamId
    ? state.teams.find((t) => t.id === project.teamId)?.name ?? null
    : null
  const coordConvId = ws?.coordinatorConversationId || project.coordinatorConversationId || ""
  const threads = ws?.threads ?? []

  return h.div
    .key(`bare-project-ws-${project.id}`)
    .class("oa-bare-settings overflow-y-auto")
    .attrs({ "data-testid": "bare-project-workspace-view" })
    .children(
      h.div.class("oa-bare-settings-inner flex flex-col gap-5").children(
        h.div.class("flex flex-wrap items-start justify-between gap-3").children(
          h.div.class("flex flex-col gap-1.5").children(
            h.div.class("flex flex-wrap items-center gap-2").children(
              h.h1
                .class("text-lg font-semibold text-primary tracking-tight")
                .children(project.name),
              teamName
                ? Badge(h, { color: "secondary", size: "sm", children: teamName })
                : Badge(h, { color: "secondary", size: "sm", children: "Personal" }),
              Badge(h, { color: "secondary", size: "sm", children: project.visibility })
            ),
            project.goal
              ? h.p.class("text-xs text-secondary").children(project.goal)
              : project.description
                ? h.p.class("text-xs text-tertiary").children(project.description)
                : null,
            project.repos.length > 0
              ? h.div.class("flex flex-wrap gap-1.5 pt-0.5").children(
                  ...project.repos.map((repo) =>
                    Badge(h, {
                      color: "secondary",
                      size: "sm",
                      className: "font-mono",
                      children: repo
                    })
                  )
                )
              : null
          ),
          h.div.class("flex items-center gap-2").children(
            coordConvId.length > 0
              ? Button(h, {
                  size: "xs",
                  variant: "outline",
                  color: "primary",
                  attrs: { "data-testid": "bare-project-open-coord-chat" },
                  onClick: cb.onOpenConversation(coordConvId),
                  children: [Icon(h, { name: "message-square", size: 12 }), h.span("Open chat")]
                })
              : null,
            Button(h, {
              size: "xs",
              variant: "ghost",
              color: "secondary",
              disabled: state.workspaceLoading || state.busy,
              onClick: cb.onRefreshWorkspace(),
              children: [Icon(h, { name: "refresh", size: 12 }), h.span("Refresh")]
            })
          )
        ),

        state.error
          ? Alert(h, {
              color: "danger",
              variant: "soft",
              title: "Workspace error",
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

        Tabs(h, {
          key: `bare-project-tabs-${project.id}`,
          value: state.workspaceTab,
          testId: "bare-project-tabs",
          onSelect: (v) =>
            cb.onSelectTab(
              v === "threads" || v === "settings" ? v : "coordinator"
            ),
          tabs: [
            {
              value: "coordinator",
              label: "Coordinator",
              icon: "sparkles",
              panel: () =>
                h.div.class("flex flex-col gap-4 pt-3").children(
                  ws
                    ? h.div.class("grid grid-cols-2 gap-2 sm:grid-cols-4").children(
                        h.div
                          .class("rounded-lg border border-subtle bg-surface-elevated p-3")
                          .children(
                            h.div.class("text-[11px] text-tertiary").children("Threads"),
                            h.div
                              .class("font-mono text-base font-semibold text-primary tabular-nums")
                              .children(String(ws.totalThreads))
                          ),
                        h.div
                          .class("rounded-lg border border-subtle bg-surface-elevated p-3")
                          .children(
                            h.div.class("text-[11px] text-tertiary").children("Working"),
                            h.div
                              .class("font-mono text-base font-semibold text-primary tabular-nums")
                              .children(String(ws.workingThreads))
                          ),
                        h.div
                          .class("rounded-lg border border-subtle bg-surface-elevated p-3")
                          .children(
                            h.div.class("text-[11px] text-tertiary").children("Waiting"),
                            h.div
                              .class("font-mono text-base font-semibold text-primary tabular-nums")
                              .children(String(ws.waitingThreads))
                          ),
                        h.div
                          .class("rounded-lg border border-subtle bg-surface-elevated p-3")
                          .children(
                            h.div.class("text-[11px] text-tertiary").children("Review"),
                            h.div
                              .class("font-mono text-base font-semibold text-primary tabular-nums")
                              .children(String(ws.reviewThreads))
                          )
                      )
                    : null,

                  h.section
                    .class("flex flex-col gap-3 rounded-lg border border-subtle bg-surface-elevated p-4")
                    .children(
                      h.div.class("flex items-center justify-between gap-2").children(
                        h.span
                          .class("text-sm font-medium text-primary")
                          .children("Message Project Coordinator"),
                        coordConvId.length > 0
                          ? Button(h, {
                              size: "xs",
                              variant: "ghost",
                              color: "secondary",
                              onClick: cb.onOpenConversation(coordConvId),
                              children: "Full transcript"
                            })
                          : null
                      ),
                      h.p
                        .class("text-xs text-tertiary")
                        .children(
                          "Ask the coordinator to plan work, route follow-ups, or spawn parallel project threads."
                        ),
                      Textarea(h, {
                        value: state.coordinatorDraft,
                        placeholder: `Tell ${project.name} coordinator what to build or investigate…`,
                        rows: 3,
                        size: "sm",
                        attrs: { "data-testid": "bare-coordinator-input" },
                        onInput: (v) => cb.onChangeCoordinatorDraft(v)
                      }),
                      h.div.class("flex items-center justify-end gap-2").children(
                        Button(h, {
                          size: "xs",
                          variant: "solid",
                          color: "primary",
                          loading: state.busy,
                          disabled: state.busy || state.coordinatorDraft.trim().length === 0,
                          attrs: { "data-testid": "bare-coordinator-send-btn" },
                          onClick: cb.onSendCoordinatorMessage(),
                          children: "Send to Coordinator"
                        })
                      ),
                      state.coordinatorReply
                        ? Alert(h, {
                            color: "info",
                            variant: "soft",
                            title: "Coordinator response",
                            description: state.coordinatorReply
                          })
                        : null
                    )
                )
            },
            {
              value: "threads",
              label: "Threads",
              icon: "message-square",
              badge: threads.length,
              panel: () =>
                h.div.class("flex flex-col gap-4 pt-3").children(
                  h.section
                    .class("flex flex-col gap-2.5 rounded-lg border border-subtle bg-surface-elevated p-4")
                    .children(
                      h.span.class("text-sm font-medium text-primary").children("New project thread"),
                      Input(h, {
                        value: state.threadDraftTitle,
                        placeholder: "Thread title (e.g. Fix mobile scroll inset)",
                        size: "sm",
                        testId: "bare-project-thread-title",
                        onInput: (v) => cb.onChangeThreadTitle(v)
                      }),
                      Textarea(h, {
                        value: state.threadDraftPrompt,
                        placeholder: "Describe the task for this thread…",
                        rows: 2,
                        size: "sm",
                        attrs: { "data-testid": "bare-project-thread-prompt" },
                        onInput: (v) => cb.onChangeThreadPrompt(v)
                      }),
                      h.div.class("flex justify-end").children(
                        Button(h, {
                          size: "xs",
                          variant: "solid",
                          color: "primary",
                          loading: state.busy,
                          disabled:
                            state.busy ||
                            (state.threadDraftTitle.trim().length === 0 &&
                              state.threadDraftPrompt.trim().length === 0),
                          attrs: { "data-testid": "bare-project-thread-spawn-btn" },
                          onClick: cb.onSpawnThread(),
                          children: "Start thread"
                        })
                      )
                    ),

                  state.workspaceLoading && threads.length === 0
                    ? h.div
                        .class("flex items-center gap-2 py-4 text-xs text-tertiary")
                        .children(LoadingIndicator(h, { size: 14 }), h.span("Loading threads…"))
                    : threads.length === 0
                      ? EmptyMessage(h, {
                          icon: "message-square",
                          title: "No threads in this project yet",
                          description: "Start a thread above or ask the Coordinator to spin up tasks."
                        })
                      : h.div.class("flex flex-col gap-2").children(
                          ...threads.map((thread) =>
                            Item(h, {
                              variant: "outline",
                              attrs: { "data-testid": `bare-project-thread-${thread.conversationId}` }
                            })
                              .key(`ws-thread-${thread.conversationId}`)
                              .children(
                                ItemContent(
                                  h,
                                  h.div.class("flex flex-col gap-0.5").children(
                                    ItemTitle(
                                      h,
                                      h.div.class("flex flex-wrap items-center gap-1.5").children(
                                        h.span(thread.title),
                                        Badge(h, {
                                          color:
                                            thread.triageState === "working"
                                              ? "info"
                                              : thread.triageState === "waiting_on_user"
                                                ? "warning"
                                                : "secondary",
                                          size: "sm",
                                          children: thread.triageState.replace(/_/g, " ")
                                        })
                                      )
                                    ),
                                    ItemDescription(
                                      h,
                                      [
                                        thread.branchName ? `branch: ${thread.branchName}` : "",
                                        thread.model ? thread.model : "",
                                        formatRelativeTime(thread.updatedAtMs)
                                      ]
                                        .filter((p) => p.length > 0)
                                        .join(" · ")
                                    )
                                  )
                                ),
                                ItemActions(
                                  h,
                                  Button(h, {
                                    size: "xs",
                                    variant: "outline",
                                    color: "primary",
                                    onClick: cb.onOpenConversation(thread.conversationId),
                                    children: "Open"
                                  })
                                )
                              )
                          )
                        )
                )
            },
            {
              value: "settings",
              label: "Settings",
              icon: "settings",
              panel: () =>
                h.div.class("flex flex-col gap-4 pt-3").children(
                  h.section
                    .class("rounded-lg border border-subtle bg-surface-elevated p-4")
                    .children(
                      renderProjectFormFields(h, state, cb, {
                        submitLabel: "Save settings",
                        showCancel: false
                      })
                    ),
                  h.section
                    .class("flex flex-wrap items-center justify-between gap-2 rounded-lg border border-subtle p-4")
                    .children(
                      h.div.class("flex flex-col gap-0.5").children(
                        h.span.class("text-xs font-medium text-primary").children("Project lifecycle"),
                        h.span
                          .class("text-xs text-tertiary")
                          .children("Archive hides this project from active lists; delete permanently removes it.")
                      ),
                      h.div.class("flex items-center gap-2").children(
                        Button(h, {
                          size: "xs",
                          variant: "outline",
                          color: "secondary",
                          disabled: state.busy,
                          onClick: cb.onToggleArchiveProject(project.id, !project.archived),
                          children: project.archived ? "Restore project" : "Archive project"
                        }),
                        Button(h, {
                          size: "xs",
                          variant: "outline",
                          color: "danger",
                          disabled: state.busy,
                          onClick: cb.onDeleteProject(project.id),
                          children: "Delete project"
                        })
                      )
                    )
                )
            }
          ]
        })
      )
    )
}
