import { Command, Component, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Queue, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import {
  filterEnvironmentsForContext,
  SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import {
  canManageTeamRole,
  TeamInvitationSummary,
  TeamPlan,
  TeamRole,
  TeamSummary,
  TeamVisibility
} from "@openagentsinc/shared/teams-projects.ts"
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle
} from "@openagentsinc/ui/ai"
import { OA_DEFAULT_MODELS } from "@openagentsinc/ui/composer"
import { ScopedConnectorsHost } from "../components/ScopedConnectorsHost.ts"
import { TeamSlackAgentHost } from "../components/TeamSlackAgentHost.ts"
import { Icon } from "@openagentsinc/ui/icons"
import {
  Alert,
  Avatar,
  Badge,
  Button,
  ButtonLink,
  EmptyMessage,
  Input,
  LoadingIndicator,
  Select,
  Tabs
} from "@openagentsinc/ui/primitives"
import {
  AcceptTeamInvitationCommand,
  CommandAck,
  CreateTeamCommand,
  InviteTeamMemberAck,
  InviteTeamMemberCommand,
  NavigateLocationCommand,
  RemoveTeamMemberCommand,
  RevokeTeamInvitationCommand,
  SaveTeamAck,
  UpdateTeamCommand,
  UpdateTeamMemberRoleCommand
} from "../commands/SessionCommands.ts"
import { CloudAccessState, TeamDetailsQuery } from "../queries/WorkspaceQueries.ts"

export const TeamsPageProps = Schema.Struct({
  activeTeamId: Schema.NullOr(Schema.String),
  teams: Schema.Array(TeamSummary),
  pendingInvitations: Schema.Array(TeamInvitationSummary),
  environments: Schema.optional(Schema.Array(SandboxEnvironment)),
  currentAccountEmail: Schema.optional(Schema.NullOr(Schema.String)),
  isDesktop: Schema.optional(Schema.Boolean),
  loading: Schema.optional(Schema.Boolean),
  cloudState: Schema.optional(CloudAccessState),
  cloudError: Schema.optional(Schema.NullOr(Schema.String))
})
export type TeamsPageProps = typeof TeamsPageProps.Type

const TeamsPageTab = Schema.Literals(["teams", "members", "slack", "connectors", "invitations"])

export const TeamsPageModel = Schema.Struct({
  tab: TeamsPageTab,
  userPickedTab: Schema.Boolean,
  returnPath: Schema.String,
  inspectedTeamId: Schema.NullOr(Schema.String),
  creating: Schema.Boolean,
  editingTeamId: Schema.NullOr(Schema.String),
  draftName: Schema.String,
  draftDescription: Schema.String,
  draftPlan: TeamPlan,
  draftVisibility: TeamVisibility,
  draftDefaultModel: Schema.String,
  draftDefaultEnvId: Schema.String,
  inviteEmail: Schema.String,
  inviteRole: TeamRole,
  busy: Schema.Boolean,
  detailsRefresh: Schema.Number,
  error: Schema.NullOr(Schema.String),
  notice: Schema.NullOr(Schema.String)
})
export type TeamsPageModel = typeof TeamsPageModel.Type

export const TeamsPageMessage = UiSchema.TaggedEnum({
  InitializedLocation: {
    tab: Schema.NullOr(TeamsPageTab),
    teamId: Schema.NullOr(Schema.String),
    returnPath: Schema.String
  },
  SelectedTab: { tab: Schema.String },
  PickedActiveTeam: { teamId: Schema.NullOr(Schema.String) },
  InspectedTeam: { teamId: Schema.String },
  StartedCreate: {},
  StartedEdit: { teamId: Schema.String },
  CancelledForm: {},
  UpdatedName: { value: Schema.String },
  UpdatedDescription: { value: Schema.String },
  UpdatedPlan: { value: Schema.String },
  UpdatedVisibility: { value: Schema.String },
  UpdatedDefaultModel: { value: Schema.String },
  UpdatedDefaultEnvId: { value: Schema.String },
  SubmittedTeamForm: {},
  SettledSaveTeam: { result: SaveTeamAck },
  ClickedArchiveTeam: { teamId: Schema.String },
  SettledArchiveTeam: { result: SaveTeamAck },
  UpdatedInviteEmail: { value: Schema.String },
  UpdatedInviteRole: { value: Schema.String },
  ClickedInvite: {},
  SettledInvite: { result: InviteTeamMemberAck },
  ChangedMemberRole: { memberAccountId: Schema.String, role: Schema.String },
  ClickedRemoveMember: { memberAccountId: Schema.String },
  SettledMemberAction: { result: CommandAck, message: Schema.String },
  ClickedAcceptInvite: { inviteId: Schema.String },
  SettledAcceptInvite: { result: SaveTeamAck },
  ClickedRevokeInvite: { inviteId: Schema.String },
  SettledRevokeInvite: { result: CommandAck },
  ClickedSignIn: {},
  ClickedRetry: {}
})
export type TeamsPageMessage = typeof TeamsPageMessage.Type

export const TeamsPageEmit = UiSchema.TaggedEnum({
  SelectedTeam: { teamId: Schema.NullOr(Schema.String) },
  ChangedTeams: { selectTeamId: Schema.optional(Schema.NullOr(Schema.String)) },
  RequestedSignIn: {},
  RequestedRetry: {}
})
export type TeamsPageEmit = typeof TeamsPageEmit.Type

const PLAN_ITEMS = [
  { value: "free", label: "Free" },
  { value: "pro", label: "Pro" },
  { value: "enterprise", label: "Enterprise" }
] as const

const TEAM_VISIBILITY_ITEMS = [
  { value: "private", label: "Private (team members only)" },
  { value: "public", label: "Public (read-only showcase for public projects)" }
] as const

const toTeamVisibility = (raw: string): TeamVisibility =>
  raw === "public" ? "public" : "private"

const ROLE_ITEMS = [
  { value: "member", label: "Member (read & write)" },
  { value: "admin", label: "Admin (manage team)" },
  { value: "viewer", label: "Viewer (read-only)" }
] as const

const OWNER_ROLE_ITEMS = [
  { value: "owner", label: "Owner (full control)" },
  ...ROLE_ITEMS
] as const

const MODEL_ITEMS = [
  { value: "__default__", label: "Use member default" },
  ...OA_DEFAULT_MODELS.map((m) => ({ value: m.id, label: m.label }))
] as const

const roleBadgeColor = (role: TeamRole): "info" | "discovery" | "secondary" =>
  role === "owner" ? "discovery" : role === "admin" ? "info" : "secondary"

const toPlan = (raw: string): TeamPlan =>
  raw === "pro" || raw === "enterprise" || raw === "personal" ? raw : "free"

const toRole = (raw: string): TeamRole =>
  raw === "owner" || raw === "admin" || raw === "viewer" ? raw : "member"

const resolveInspectedTeamId = (props: TeamsPageProps, model: TeamsPageModel): string | null => {
  if (model.inspectedTeamId && props.teams.some((t) => t.id === model.inspectedTeamId)) {
    return model.inspectedTeamId
  }
  if (props.activeTeamId && props.teams.some((t) => t.id === props.activeTeamId)) {
    return props.activeTeamId
  }
  return props.teams[0]?.id ?? null
}

const teamsLocationQuerySubscription = Subscription.make(
  "openagents/TeamsPageLocationQuery",
  Stream.callback<typeof TeamsPageMessage.Type>((queue) =>
    Effect.sync(() => {
      if (typeof window === "undefined") return
      const search = window.location.search || ""
      const params = new URLSearchParams(search)
      const rawTab = (params.get("tab") ?? "").trim()
      const inviteId = (params.get("invite") ?? "").trim()
      const teamId = (params.get("team") ?? "").trim()
      const tab: typeof TeamsPageTab.Type | null =
        inviteId.length > 0 || rawTab === "invitations"
          ? "invitations"
          : rawTab === "slack"
            ? "slack"
            : teamId.length > 0
              ? "members"
              : rawTab === "teams" || rawTab === "members" || rawTab === "connectors"
                ? rawTab
                : null
      const returnPath = `/teams${search}`
      Queue.offerUnsafe(
        queue,
        TeamsPageMessage.InitializedLocation({
          tab,
          teamId: teamId.length > 0 ? teamId : null,
          returnPath
        })
      )
    })
  )
)

export const TeamsPage = Html.component({
  name: "TeamsPage",
  props: TeamsPageProps,
  model: TeamsPageModel,
  message: TeamsPageMessage,
  events: TeamsPageEmit,
  queries: {
    details: {
      query: TeamDetailsQuery,
      args: ({ props, model }) => ({
        teamId: resolveInspectedTeamId(props, model),
        refresh: 1 + model.detailsRefresh
      })
    }
  }
}).make({
  init: () => ({
    tab: "teams" as const,
    userPickedTab: false,
    returnPath: "/teams",
    inspectedTeamId: null,
    creating: false,
    editingTeamId: null,
    draftName: "",
    draftDescription: "",
    draftPlan: "free" as const,
    draftVisibility: "private" as const,
    draftDefaultModel: "__default__",
    draftDefaultEnvId: "__default__",
    inviteEmail: "",
    inviteRole: "member" as const,
    busy: false,
    detailsRefresh: 0,
    error: null,
    notice: null
  }),
  subscriptions: () => [teamsLocationQuerySubscription],
  update: {
    InitializedLocation: ($, { returnPath, tab, teamId }) =>
      $.evolve({
        returnPath,
        ...(tab !== null ? { tab, userPickedTab: true } : {}),
        ...(teamId !== null ? { inspectedTeamId: teamId } : {})
      }),

    SelectedTab: ($, { tab }) =>
      tab === "teams" ||
      tab === "members" ||
      tab === "slack" ||
      tab === "connectors" ||
      tab === "invitations"
        ? $.evolve({ tab, userPickedTab: true, error: null, notice: null })
        : $.model,

    ClickedSignIn: ($) =>
      $.props.isDesktop === true
        ? $.emit(TeamsPageEmit.RequestedSignIn())
        : $.run(
            Command.map(
              NavigateLocationCommand.make({
                href: `/login?next=${encodeURIComponent($.model.returnPath || "/teams")}`
              }),
              () => Component.noop
            )
          ),

    ClickedRetry: ($) =>
      $.evolve({ detailsRefresh: $.model.detailsRefresh + 1, error: null }).emit(
        TeamsPageEmit.RequestedRetry()
      ),

    PickedActiveTeam: ($, { teamId }) =>
      $.evolve({
        inspectedTeamId: teamId,
        error: null,
        notice: teamId === null ? "Switched to Personal workspace." : "Switched active team."
      }).emit(TeamsPageEmit.SelectedTeam({ teamId })),

    InspectedTeam: ($, { teamId }) =>
      $.evolve({
        inspectedTeamId: teamId,
        tab: "members",
        creating: false,
        editingTeamId: null,
        detailsRefresh: $.model.detailsRefresh + 1,
        error: null,
        notice: null
      }),

    StartedCreate: ($) =>
      $.evolve({
        tab: "teams",
        creating: true,
        editingTeamId: null,
        draftName: "",
        draftDescription: "",
        draftPlan: "free",
        draftVisibility: "private",
        draftDefaultModel: "__default__",
        draftDefaultEnvId: "__default__",
        error: null,
        notice: null
      }),

    StartedEdit: ($, { teamId }) => {
      const target = $.props.teams.find((t) => t.id === teamId)
      if (!target) return $.model
      return $.evolve({
        tab: "teams",
        creating: false,
        editingTeamId: target.id,
        draftName: target.name,
        draftDescription: target.description,
        draftPlan: target.plan,
        draftVisibility: target.visibility ?? "private",
        draftDefaultModel: target.defaultModel ?? "__default__",
        draftDefaultEnvId: target.defaultEnvironmentId ?? "__default__",
        error: null,
        notice: null
      })
    },

    CancelledForm: ($) =>
      $.evolve({
        creating: false,
        editingTeamId: null,
        error: null,
        notice: null
      }),

    UpdatedName: ($, { value }) => $.evolve({ draftName: value, error: null }),
    UpdatedDescription: ($, { value }) => $.evolve({ draftDescription: value, error: null }),
    UpdatedPlan: ($, { value }) => $.evolve({ draftPlan: toPlan(value), error: null }),
    UpdatedVisibility: ($, { value }) =>
      $.evolve({ draftVisibility: toTeamVisibility(value), error: null }),
    UpdatedDefaultModel: ($, { value }) => $.evolve({ draftDefaultModel: value, error: null }),
    UpdatedDefaultEnvId: ($, { value }) => $.evolve({ draftDefaultEnvId: value, error: null }),

    SubmittedTeamForm: ($) => {
      const name = $.model.draftName.trim()
      if (name.length === 0) {
        return $.evolve({ error: "Team name is required." })
      }
      if ($.model.creating) {
        return $.evolve({ busy: true, error: null, notice: null }).run(
          Command.map(
            CreateTeamCommand.make({
              name,
              description: $.model.draftDescription.trim(),
              plan: $.model.draftPlan,
              visibility: $.model.draftVisibility
            }),
            (result) => TeamsPageMessage.SettledSaveTeam({ result })
          )
        )
      }
      if ($.model.editingTeamId) {
        const defaultModel =
          $.model.draftDefaultModel === "__default__" ? "" : $.model.draftDefaultModel
        const defaultEnvironmentId =
          $.model.draftDefaultEnvId === "__default__" ? "" : $.model.draftDefaultEnvId
        return $.evolve({ busy: true, error: null, notice: null }).run(
          Command.map(
            UpdateTeamCommand.make({
              teamId: $.model.editingTeamId,
              name,
              description: $.model.draftDescription.trim(),
              plan: $.model.draftPlan,
              visibility: $.model.draftVisibility,
              defaultModel,
              defaultEnvironmentId
            }),
            (result) => TeamsPageMessage.SettledSaveTeam({ result })
          )
        )
      }
      return $.model
    },

    SettledSaveTeam: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({ busy: false, error: result.message })
      }
      return $.evolve({
        busy: false,
        creating: false,
        editingTeamId: null,
        inspectedTeamId: result.team.id,
        detailsRefresh: $.model.detailsRefresh + 1,
        error: null,
        notice: `Saved team "${result.team.name}".`
      }).emit(TeamsPageEmit.ChangedTeams({ selectTeamId: result.team.id }))
    },

    ClickedArchiveTeam: ($, { teamId }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        Command.map(
          UpdateTeamCommand.make({ teamId, status: "archived" }),
          (result) => TeamsPageMessage.SettledArchiveTeam({ result })
        )
      ),

    SettledArchiveTeam: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({ busy: false, error: result.message })
      }
      const resetToPersonal = $.props.activeTeamId === result.team.id
      return $.evolve({
        busy: false,
        editingTeamId: null,
        inspectedTeamId: null,
        error: null,
        notice: `Archived team "${result.team.name}".`
      }).emit(
        TeamsPageEmit.ChangedTeams({
          ...(resetToPersonal ? { selectTeamId: null } : {})
        })
      )
    },

    UpdatedInviteEmail: ($, { value }) => $.evolve({ inviteEmail: value, error: null }),
    UpdatedInviteRole: ($, { value }) => $.evolve({ inviteRole: toRole(value), error: null }),

    ClickedInvite: ($) => {
      const teamId = resolveInspectedTeamId($.props, $.model)
      const email = $.model.inviteEmail.trim()
      if (!teamId) {
        return $.evolve({ error: "Select a team first." })
      }
      if (email.length === 0 || !email.includes("@")) {
        return $.evolve({ error: "Enter a valid member email address." })
      }
      return $.evolve({ busy: true, error: null, notice: null }).run(
        Command.map(
          InviteTeamMemberCommand.make({
            teamId,
            email,
            role: $.model.inviteRole
          }),
          (result) => TeamsPageMessage.SettledInvite({ result })
        )
      )
    },

    SettledInvite: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({ busy: false, error: result.message })
      }
      const notice =
        result.kind === "added"
          ? result.emailDelivered === true
            ? `Added ${result.email} to the team and sent a notification email.`
            : result.emailDelivered === false && result.emailError
              ? `Added ${result.email} directly to the team (email notification failed: ${result.emailError}).`
              : `Added ${result.email} directly to the team.`
          : result.emailDelivered === true
            ? `Sent invitation email to ${result.email} (valid 7 days).`
            : result.emailDelivered === false && result.emailError
              ? `Created pending invitation for ${result.email} (valid 7 days), but email delivery failed (${result.emailError}). They can accept at /teams?tab=invitations.`
              : result.emailDelivered === false
                ? `Created pending invitation for ${result.email} (valid 7 days). Share /teams?tab=invitations so they can sign in and accept.`
                : `Sent invitation to ${result.email} (valid 7 days).`
      return $.evolve({
        busy: false,
        inviteEmail: "",
        detailsRefresh: $.model.detailsRefresh + 1,
        error: null,
        notice
      }).emit(TeamsPageEmit.ChangedTeams({}))
    },

    ChangedMemberRole: ($, { memberAccountId, role }) => {
      const teamId = resolveInspectedTeamId($.props, $.model)
      if (!teamId) return $.model
      return $.evolve({ busy: true, error: null, notice: null }).run(
        Command.map(
          UpdateTeamMemberRoleCommand.make({
            teamId,
            memberAccountId,
            role: toRole(role)
          }),
          (result) =>
            TeamsPageMessage.SettledMemberAction({
              result,
              message: "Updated member role."
            })
        )
      )
    },

    ClickedRemoveMember: ($, { memberAccountId }) => {
      const teamId = resolveInspectedTeamId($.props, $.model)
      if (!teamId) return $.model
      return $.evolve({ busy: true, error: null, notice: null }).run(
        Command.map(
          RemoveTeamMemberCommand.make({ teamId, memberAccountId }),
          (result) =>
            TeamsPageMessage.SettledMemberAction({
              result,
              message: "Removed member from team."
            })
        )
      )
    },

    SettledMemberAction: ($, { result, message }) => {
      if (result._tag === "Failed") {
        return $.evolve({ busy: false, error: result.message })
      }
      return $.evolve({
        busy: false,
        detailsRefresh: $.model.detailsRefresh + 1,
        error: null,
        notice: message
      }).emit(TeamsPageEmit.ChangedTeams({}))
    },

    ClickedAcceptInvite: ($, { inviteId }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        Command.map(
          AcceptTeamInvitationCommand.make({ inviteId }),
          (result) => TeamsPageMessage.SettledAcceptInvite({ result })
        )
      ),

    SettledAcceptInvite: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({ busy: false, error: result.message })
      }
      return $.evolve({
        busy: false,
        tab: "teams",
        inspectedTeamId: result.team.id,
        detailsRefresh: $.model.detailsRefresh + 1,
        error: null,
        notice: `Joined team "${result.team.name}".`
      }).emit(TeamsPageEmit.ChangedTeams({ selectTeamId: result.team.id }))
    },

    ClickedRevokeInvite: ($, { inviteId }) =>
      $.evolve({ busy: true, error: null, notice: null }).run(
        Command.map(
          RevokeTeamInvitationCommand.make({ inviteId }),
          (result) => TeamsPageMessage.SettledRevokeInvite({ result })
        )
      ),

    SettledRevokeInvite: ($, { result }) => {
      if (result._tag === "Failed") {
        return $.evolve({ busy: false, error: result.message })
      }
      return $.evolve({
        busy: false,
        detailsRefresh: $.model.detailsRefresh + 1,
        error: null,
        notice: "Invitation revoked."
      }).emit(TeamsPageEmit.ChangedTeams({}))
    }
  },
  view: (h, model) => {
    const props = h.props
    const isFormOpen = model.creating || model.editingTeamId !== null
    const inspectedId = resolveInspectedTeamId(props, model)
    const detailsRes = h.queries.details
    const details = AsyncResult.isSuccess(detailsRes) ? detailsRes.value : null
    const canManageInspected = details !== null && canManageTeamRole(details.currentUserRole)

    const renderTeamsTab = () => {
      if (isFormOpen) {
        return h.div
          .class("flex flex-col gap-3.5 rounded-xl border border-default bg-surface p-5")
          .children(
            h.div.class("flex items-center justify-between gap-2").children(
              h.span.class("text-sm font-medium text-primary").children(
                model.creating ? "Create Team" : "Edit Team Settings"
              ),
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                onClick: TeamsPageMessage.CancelledForm(),
                children: "Back to list"
              })
            ),
            h.div.class("flex flex-col gap-1.5").children(
              h.span.class("text-xs font-medium text-secondary").children("Team Name"),
              Input(h, {
                value: model.draftName,
                placeholder: "e.g. Core Engineering",
                size: "sm",
                ariaLabel: "Team name",
                testId: "team-name-input",
                onInput: (value) => TeamsPageMessage.UpdatedName({ value })
              })
            ),
            h.div.class("flex flex-col gap-1.5").children(
              h.span.class("text-xs font-medium text-secondary").children("Description"),
              Input(h, {
                value: model.draftDescription,
                placeholder: "Shared projects, repos, and sessions for this team",
                size: "sm",
                ariaLabel: "Team description",
                testId: "team-description-input",
                onInput: (value) => TeamsPageMessage.UpdatedDescription({ value })
              })
            ),
            h.div.class("grid grid-cols-1 gap-3 sm:grid-cols-2").children(
              h.div.class("flex flex-col gap-1.5").children(
                h.span.class("text-xs font-medium text-secondary").children("Plan"),
                Select(h, {
                  key: "team-plan-select",
                  props: {
                    value: model.draftPlan,
                    items: [...PLAN_ITEMS],
                    size: "sm",
                    block: true,
                    ariaLabel: "Team plan",
                    testId: "team-plan-select"
                  },
                  onEmit: {
                    Picked: ({ value }) => TeamsPageMessage.UpdatedPlan({ value })
                  }
                })
              ),
              h.div.class("flex flex-col gap-1.5").children(
                h.span.class("text-xs font-medium text-secondary").children("Visibility"),
                Select(h, {
                  key: "team-visibility-select",
                  props: {
                    value: model.draftVisibility,
                    items: [...TEAM_VISIBILITY_ITEMS],
                    size: "sm",
                    block: true,
                    ariaLabel: "Team visibility",
                    testId: "team-visibility-select"
                  },
                  onEmit: {
                    Picked: ({ value }) => TeamsPageMessage.UpdatedVisibility({ value })
                  }
                })
              ),
              !model.creating
                ? h.div.class("flex flex-col gap-1.5").children(
                  h.span.class("text-xs font-medium text-secondary").children("Default Model"),
                  Select(h, {
                    key: "team-default-model-select",
                    props: {
                      value: model.draftDefaultModel,
                      items: [...MODEL_ITEMS],
                      size: "sm",
                      block: true,
                      ariaLabel: "Team default model",
                      testId: "team-model-select"
                    },
                    onEmit: {
                      Picked: ({ value }) => TeamsPageMessage.UpdatedDefaultModel({ value })
                    }
                  })
                )
                : null
            ),
            !model.creating && (props.environments ?? []).length > 0
              ? (() => {
                const editingTeam = model.editingTeamId
                  ? props.teams.find((t) => t.id === model.editingTeamId) ?? null
                  : null
                const scopedTeamEnvs = filterEnvironmentsForContext({
                  environments: props.environments ?? [],
                  activeTeamId: model.editingTeamId,
                  teams: props.teams,
                  includeEnvId: editingTeam?.defaultEnvironmentId ?? null
                })
                return h.div.class("flex flex-col gap-1.5").children(
                  h.span.class("text-xs font-medium text-secondary").children("Default Environment"),
                  Select(h, {
                    key: `team-default-env-select-${model.editingTeamId ?? "none"}`,
                    props: {
                      value: model.draftDefaultEnvId,
                      items: [
                        { value: "__default__", label: "Use member default" },
                        ...scopedTeamEnvs.map((env) => ({
                          value: env.id,
                          label: `${env.name} (${env.repos.length} ${env.repos.length === 1 ? "repo" : "repos"})`
                        }))
                      ],
                      size: "sm",
                      block: true,
                      ariaLabel: "Team default environment",
                      testId: "team-env-select"
                    },
                    onEmit: {
                      Picked: ({ value }) => TeamsPageMessage.UpdatedDefaultEnvId({ value })
                    }
                  })
                )
              })()
              : null,
            h.div.class("flex flex-wrap items-center justify-between gap-2 pt-2").children(
              model.editingTeamId !== null
                ? Button(h, {
                  color: "danger",
                  variant: "ghost",
                  size: "sm",
                  loading: model.busy,
                  attrs: { "data-testid": "team-archive-btn" },
                  onClick: TeamsPageMessage.ClickedArchiveTeam({ teamId: model.editingTeamId }),
                  children: [Icon(h, { name: "archive", size: 13 }), h.span("Archive Team")]
                })
                : h.span(""),
              h.div.class("flex items-center gap-2").children(
                Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "sm",
                  onClick: TeamsPageMessage.CancelledForm(),
                  children: "Cancel"
                }),
                Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "sm",
                  loading: model.busy,
                  attrs: { "data-testid": "team-save-btn" },
                  onClick: TeamsPageMessage.SubmittedTeamForm(),
                  children: model.creating ? "Create Team" : "Save Changes"
                })
              )
            )
          )
      }

      const personalActive = props.activeTeamId === null
      return h.div.class("flex flex-col gap-2.5").children(
        Item(h, {
          variant: personalActive ? "outline" : "default",
          attrs: { "data-testid": "team-card-personal" }
        }).children(
          ItemMedia(h, { icon: "user", size: 15 }),
          ItemContent(h, [
            ItemTitle(
              h,
              h.div.class("flex flex-wrap items-center gap-2").children(
                h.span("Personal Workspace"),
                personalActive
                  ? Badge(h, {
                    color: "success",
                    variant: "soft",
                    size: "sm",
                    pill: true,
                    children: "Active"
                  })
                  : null
              )
            ),
            ItemDescription(
              h,
              "Private personal projects and sessions visible only to your account."
            )
          ]),
          ItemActions(h, [
            !personalActive
              ? Button(h, {
                color: "primary",
                variant: "soft",
                size: "xs",
                attrs: { "data-testid": "team-use-personal" },
                onClick: TeamsPageMessage.PickedActiveTeam({ teamId: null }),
                children: "Use"
              })
              : null
          ])
        ),

        ...props.teams.map((team) => {
          const isActive = props.activeTeamId === team.id
          const canManage = canManageTeamRole(team.role)
          return Item(h, {
            variant: isActive ? "outline" : "default",
            attrs: { "data-testid": `team-card-${team.id}` }
          }).key(team.id).children(
            ItemMedia(h, { icon: "users", size: 15 }),
            ItemContent(h, [
              ItemTitle(
                h,
                h.div.class("flex flex-wrap items-center gap-2").children(
                  h.span(team.name),
                  isActive
                    ? Badge(h, {
                      color: "success",
                      variant: "soft",
                      size: "sm",
                      pill: true,
                      children: "Active"
                    })
                    : null,
                  Badge(h, {
                    color: roleBadgeColor(team.role),
                    variant: "soft",
                    size: "sm",
                    children: team.role
                  }),
                  team.visibility === "public"
                    ? Badge(h, {
                      color: "info",
                      variant: "soft",
                      size: "sm",
                      children: "public"
                    })
                    : null,
                  Badge(h, {
                    color: "secondary",
                    variant: "outline",
                    size: "sm",
                    className: "font-mono",
                    children: `${team.memberCount} ${team.memberCount === 1 ? "member" : "members"} · ${team.projectCount} ${team.projectCount === 1 ? "project" : "projects"}`
                  })
                )
              ),
              ItemDescription(
                h,
                team.description.length > 0
                  ? team.description
                  : `Shared workspace · /${team.slug} — all team members can access shared projects and sessions.`
              )
            ]),
            ItemActions(h, [
              !isActive
                ? Button(h, {
                  color: "primary",
                  variant: "soft",
                  size: "xs",
                  attrs: { "data-testid": `team-use-${team.id}` },
                  onClick: TeamsPageMessage.PickedActiveTeam({ teamId: team.id }),
                  children: "Use"
                })
                : null,
              team.visibility === "public"
                ? ButtonLink(h, {
                  href: team.slug === "openagents" ? "/openagents" : `/p/${encodeURIComponent(team.slug)}`,
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  attrs: { "data-testid": `team-public-link-${team.id}` },
                  children: [Icon(h, { name: "globe", size: 12 }), "Public"]
                })
                : null,
              Button(h, {
                color: "secondary",
                variant: "ghost",
                size: "xs",
                attrs: { "data-testid": `team-members-${team.id}` },
                onClick: TeamsPageMessage.InspectedTeam({ teamId: team.id }),
                children: "Members"
              }),
              canManage
                ? Button(h, {
                  color: "secondary",
                  variant: "ghost",
                  size: "xs",
                  attrs: { "data-testid": `team-edit-${team.id}` },
                  onClick: TeamsPageMessage.StartedEdit({ teamId: team.id }),
                  children: "Edit"
                })
                : null
            ])
          )
        })
      )
    }

    const renderMembersTab = () => {
      if (props.teams.length === 0) {
        if (props.loading === true) {
          return h.div
            .attrs({ "data-testid": "teams-loading-state" })
            .class("flex items-center justify-center py-12")
            .children(LoadingIndicator(h, { size: 18, label: "Loading teams" }))
        }
        return EmptyMessage(h, {
          icon: "users",
          title: "No teams yet",
          description: "Create a team to invite teammates and share projects and sessions.",
          actions: Button(h, {
            color: "primary",
            variant: "solid",
            size: "sm",
            onClick: TeamsPageMessage.StartedCreate(),
            children: [Icon(h, { name: "plus", size: 14 }), h.span("Create Team")]
          })
        })
      }

      return h.div.class("flex flex-col gap-3.5").children(
        h.div.class("flex items-center justify-between gap-2").children(
          h.span.class("text-xs font-medium text-secondary").children("Team"),
          h.div.class("w-60").children(
            Select(h, {
              key: "members-team-select",
              props: {
                value: inspectedId,
                items: props.teams.map((t) => ({ value: t.id, label: t.name })),
                size: "xs",
                block: true,
                ariaLabel: "Select team to manage members",
                testId: "members-team-select"
              },
              onEmit: {
                Picked: ({ value }) => TeamsPageMessage.InspectedTeam({ teamId: value })
              }
            })
          )
        ),

        AsyncResult.isInitial(detailsRes)
          ? h.div.class("flex items-center justify-center py-8").children(
            LoadingIndicator(h, { size: 16, label: "Loading team members" })
          )
          : details === null
            ? EmptyMessage(h, {
              icon: "users",
              title: "Team details unavailable",
              description: "Select one of your teams to manage its members."
            })
            : h.div.class("flex flex-col gap-3").children(
              canManageInspected
                ? h.div
                  .class(
                    "flex flex-col gap-2 rounded-xl border border-subtle bg-surface-secondary p-4"
                  )
                  .children(
                    h.span.class("text-xs font-medium text-primary").children(
                      "Invite Member by Email"
                    ),
                    h.div.class("flex flex-wrap items-center gap-2").children(
                      h.div.class("min-w-[12rem] flex-1").children(
                        Input(h, {
                          value: model.inviteEmail,
                          placeholder: "teammate@company.com",
                          size: "sm",
                          ariaLabel: "Member email",
                          testId: "team-invite-email-input",
                          onInput: (value) => TeamsPageMessage.UpdatedInviteEmail({ value }),
                          onKeyDown: ({ key }) =>
                            key === "Enter" ? TeamsPageMessage.ClickedInvite() : undefined
                        })
                      ),
                      h.div.class("w-44").children(
                        Select(h, {
                          key: "team-invite-role-select",
                          props: {
                            value: model.inviteRole,
                            items:
                              details.currentUserRole === "owner"
                                ? [...OWNER_ROLE_ITEMS]
                                : [...ROLE_ITEMS],
                            size: "sm",
                            block: true,
                            ariaLabel: "Member role",
                            testId: "team-invite-role-select"
                          },
                          onEmit: {
                            Picked: ({ value }) => TeamsPageMessage.UpdatedInviteRole({ value })
                          }
                        })
                      ),
                      Button(h, {
                        color: "primary",
                        variant: "solid",
                        size: "sm",
                        loading: model.busy,
                        attrs: { "data-testid": "team-invite-submit-btn" },
                        onClick: TeamsPageMessage.ClickedInvite(),
                        children: [Icon(h, { name: "user-plus", size: 13 }), h.span("Invite")]
                      })
                    ),
                    h.p.class("text-xs text-tertiary").children(
                      "Existing OpenAgents users are added immediately; others receive a 7-day pending invite."
                    )
                  )
                : null,

              h.div.class("flex flex-col gap-2").children(
                h.span.class("text-xs font-medium text-secondary").children(
                  `Members (${details.members.length})`
                ),
                ...details.members.map((m) => {
                  const display = m.displayName || m.email || m.accountId
                  const canEditThisRole =
                    canManageInspected &&
                    (details.currentUserRole === "owner" || m.role !== "owner")
                  return Item(h, {
                    variant: "default",
                    attrs: { "data-testid": `team-member-${m.accountId}` }
                  }).key(m.accountId).children(
                    Avatar(h, { name: display, size: 28 }),
                    ItemContent(h, [
                      ItemTitle(
                        h,
                        h.div.class("flex flex-wrap items-center gap-2").children(
                          h.span(display),
                          Badge(h, {
                            color: roleBadgeColor(m.role),
                            variant: "soft",
                            size: "sm",
                            children: m.role
                          })
                        )
                      ),
                      ItemDescription(
                        h,
                        m.email && m.displayName ? m.email : m.accountId
                      )
                    ]),
                    ItemActions(h, [
                      canEditThisRole
                        ? h.div.class("w-36").children(
                          Select(h, {
                            key: `member-role-${m.accountId}`,
                            props: {
                              value: m.role,
                              items:
                                details.currentUserRole === "owner"
                                  ? [...OWNER_ROLE_ITEMS]
                                  : [...ROLE_ITEMS],
                              size: "xs",
                              block: true,
                              ariaLabel: `Role for ${display}`,
                              testId: `member-role-${m.accountId}`
                            },
                            onEmit: {
                              Picked: ({ value }) =>
                                TeamsPageMessage.ChangedMemberRole({
                                  memberAccountId: m.accountId,
                                  role: value
                                })
                            }
                          })
                        )
                        : null,
                      canEditThisRole
                        ? Button(h, {
                          color: "danger",
                          variant: "ghost",
                          size: "xs",
                          uniform: true,
                          loading: model.busy,
                          attrs: {
                            "aria-label": `Remove ${display}`,
                            "data-testid": `member-remove-${m.accountId}`
                          },
                          onClick: TeamsPageMessage.ClickedRemoveMember({
                            memberAccountId: m.accountId
                          }),
                          children: Icon(h, { name: "trash", size: 12 })
                        })
                        : null
                    ])
                  )
                })
              ),

              details.invitations.length > 0
                ? h.div.class("flex flex-col gap-2 pt-1").children(
                  h.span.class("text-xs font-medium text-secondary").children(
                    `Pending Outbound Invitations (${details.invitations.length})`
                  ),
                  ...details.invitations.map((inv) =>
                    Item(h, {
                      variant: "default",
                      attrs: { "data-testid": `team-outbound-invite-${inv.id}` }
                    }).key(inv.id).children(
                      ItemMedia(h, { icon: "clock", size: 14 }),
                      ItemContent(h, [
                        ItemTitle(
                          h,
                          h.div.class("flex items-center gap-2").children(
                            h.span(inv.email),
                            Badge(h, {
                              color: "secondary",
                              variant: "soft",
                              size: "sm",
                              children: inv.role
                            })
                          )
                        ),
                        ItemDescription(h, "Pending acceptance")
                      ]),
                      ItemActions(h, [
                        canManageInspected
                          ? Button(h, {
                            color: "danger",
                            variant: "ghost",
                            size: "xs",
                            loading: model.busy,
                            attrs: { "data-testid": `revoke-invite-${inv.id}` },
                            onClick: TeamsPageMessage.ClickedRevokeInvite({ inviteId: inv.id }),
                            children: "Revoke"
                          })
                          : null
                      ])
                    )
                  )
                )
                : null
            )
      )
    }

    const renderInvitationsTab = () => {
      if (props.pendingInvitations.length === 0) {
        return EmptyMessage(h, {
          icon: "inbox",
          title: "No pending invitations",
          description: props.currentAccountEmail
            ? `Invitations sent to ${props.currentAccountEmail} will appear here.`
            : "Team invitations addressed to your account email will appear here."
        })
      }
      return h.div.class("flex flex-col gap-2").children(
        ...props.pendingInvitations.map((inv) =>
          Item(h, {
            variant: "outline",
            attrs: { "data-testid": `incoming-invite-${inv.id}` }
          }).key(inv.id).children(
            ItemMedia(h, { icon: "users", size: 15 }),
            ItemContent(h, [
              ItemTitle(
                h,
                h.div.class("flex items-center gap-2").children(
                  h.span(inv.teamName || inv.teamId),
                  Badge(h, {
                    color: roleBadgeColor(inv.role),
                    variant: "soft",
                    size: "sm",
                    children: inv.role
                  })
                )
              ),
              ItemDescription(h, `Invited as ${inv.role} (${inv.email})`)
            ]),
            ItemActions(h, [
              Button(h, {
                color: "primary",
                variant: "solid",
                size: "xs",
                loading: model.busy,
                attrs: { "data-testid": `accept-invite-${inv.id}` },
                onClick: TeamsPageMessage.ClickedAcceptInvite({ inviteId: inv.id }),
                children: "Accept & Join"
              })
            ])
          )
        )
      )
    }

    const showSignInState = props.cloudState === "unauthenticated" && props.teams.length === 0

    return h.main
      .attrs({ "data-testid": "teams-page" })
      .class("flex-1 overflow-y-auto px-4 py-6 sm:px-8 sm:py-8")
      .children(
        h.div.class("mx-auto flex w-full max-w-4xl flex-col gap-5").children(
          h.div.class("flex flex-wrap items-start justify-between gap-3").children(
            h.div.class("flex flex-col gap-1").children(
              h.h2.class("text-lg font-semibold text-primary").children("Teams & Collaboration"),
              h.p.class("text-xs text-secondary").children(
                "Switch between your Personal workspace and shared Teams. Team members share projects and sessions creator-agnostically."
              )
            ),
            isFormOpen
              ? Button(h, {
                color: "secondary",
                variant: "outline",
                size: "sm",
                onClick: TeamsPageMessage.CancelledForm(),
                children: [Icon(h, { name: "arrow-left", size: 13 }), h.span("Back to Teams")]
              })
              : showSignInState
                ? null
                : Button(h, {
                  color: "primary",
                  variant: "solid",
                  size: "sm",
                  attrs: { "data-testid": "team-new-btn" },
                  onClick: TeamsPageMessage.StartedCreate(),
                  children: [Icon(h, { name: "plus", size: 14 }), h.span("New Team")]
                })
          ),

          model.error !== null
            ? Alert(h, {
              color: "danger",
              variant: "soft",
              description: model.error
            })
            : null,

          model.notice !== null
            ? Alert(h, {
              color: "success",
              variant: "soft",
              description: model.notice
            })
            : null,

          props.cloudState === "offline"
            ? Alert(h, {
              color: "warning",
              variant: "soft",
              title: "Offline",
              description:
                props.cloudError ||
                "Unable to reach OpenAgents Cloud. Local workspace chats remain available offline.",
              actions: Button(h, {
                color: "secondary",
                variant: "outline",
                size: "xs",
                attrs: { "data-testid": "teams-retry-btn" },
                onClick: TeamsPageMessage.ClickedRetry(),
                children: "Retry"
              }),
              attrs: { "data-testid": "teams-offline-alert" }
            })
            : null,

          showSignInState
            ? EmptyMessage(h, {
              icon: model.tab === "invitations" ? "inbox" : "users",
              title:
                model.tab === "invitations"
                  ? "Sign in to accept your team invitation"
                  : "Sign in to manage Teams",
              description:
                model.tab === "invitations"
                  ? "Sign in or create an OpenAgents account with the invited email address to accept your team invitation and collaborate on shared projects."
                  : "Sign in to OpenAgents Cloud to create shared teams, invite collaborators, and sync team projects. Local chat stays available offline.",
              actions: Button(h, {
                color: "primary",
                variant: "solid",
                size: "sm",
                attrs: { "data-testid": "teams-signin-btn" },
                onClick: TeamsPageMessage.ClickedSignIn(),
                children: "Sign in"
              }),
              attrs: { "data-testid": "teams-signin-state" }
            })
            : Tabs(h, {
              key: "teams-page-tabs",
              value:
                !model.userPickedTab &&
                model.tab === "teams" &&
                props.teams.length === 0 &&
                props.pendingInvitations.length > 0
                  ? "invitations"
                  : model.tab,
              onSelect: (tab) => TeamsPageMessage.SelectedTab({ tab }),
              tabs: [
                {
                  value: "teams",
                  label: "Teams",
                  icon: "users",
                  badge: props.teams.length > 0 ? props.teams.length : undefined,
                  panel: renderTeamsTab
                },
                {
                  value: "members",
                  label: "Members",
                  icon: "user-plus",
                  panel: renderMembersTab
                },
                {
                  value: "slack",
                  label: "Slack Agent",
                  icon: "bot",
                  panel: () => {
                    const targetTeam =
                      props.teams.find((t) => t.id === inspectedId) ?? props.teams[0] ?? null
                    if (!targetTeam) {
                      return EmptyMessage(h, {
                        icon: "bot",
                        title: "Select or create a team first",
                        description:
                          "Create a team to pair @OpenAgents in your Slack workspace with multiplayer threads, Socket Mode, and $0.00 Agent Q or Cloud execution."
                      })
                    }
                    const canManageSelected =
                      details && details.team.id === targetTeam.id
                        ? canManageTeamRole(details.currentUserRole)
                        : canManageTeamRole(targetTeam.role)
                    return TeamSlackAgentHost(h, {
                      key: `team-slack-agent-${targetTeam.id}`,
                      props: {
                        teamId: targetTeam.id,
                        teamName: targetTeam.name,
                        canManage: canManageSelected
                      }
                    })
                  }
                },
                {
                  value: "connectors",
                  label: "Connectors",
                  icon: "folder",
                  panel: () => {
                    const targetTeam =
                      props.teams.find((t) => t.id === inspectedId) ?? props.teams[0] ?? null
                    if (!targetTeam) {
                      return EmptyMessage(h, {
                        icon: "folder",
                        title: "Select or create a team first",
                        description:
                          "Create a team to mount shared Google Drive folders and third-party OAuth connectors inherited by all projects in that team."
                      })
                    }
                    return ScopedConnectorsHost(h, {
                      key: `team-scoped-connectors-${targetTeam.id}`,
                      props: {
                        scope: "team",
                        scopeId: targetTeam.id,
                        scopeLabel: targetTeam.name,
                        returnTo: "/teams"
                      }
                    })
                  }
                },
                {
                  value: "invitations",
                  label: "Invitations",
                  icon: "inbox",
                  badge:
                    props.pendingInvitations.length > 0
                      ? props.pendingInvitations.length
                      : undefined,
                  panel: renderInvitationsTab
                }
              ]
            })
        )
      )
  }
})
