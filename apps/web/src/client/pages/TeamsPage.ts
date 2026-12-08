// The Teams map (docs/design/DESIGN-SYSTEM.md §5.4, roadmap 3.4 and 6.3).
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
import { OA_DEFAULT_MODELS } from "@openagentsinc/ui/composer"
import {
  Advanced,
  SplineGraph,
  type SplineGraphEdge,
  SplineGraphInspector,
  type SplineGraphInspectorDetail,
  type SplineGraphInspectorMenuItem,
  splineGraphInspectorRing,
  type SplineGraphNode,
  type SplineGraphState,
  type UiSlot
} from "@openagentsinc/ui"
import { Alert, Button, Dialog, Input, Menu } from "@openagentsinc/ui/primitives"
import {
  type AppTeamsProjectsState,
  teamIdOfNode,
  TEAMS_MAP_INITIAL_STATE,
  TeamsMapState
} from "../app/teamsProjectsState.ts"
import {
  count,
  mapPage,
  graphFitWidth,
  narrowViewport,
  type SheetSelect,
  sheetError,
  sheetSelect,
  statusAlert
} from "../components/graphPage.ts"
import { ScopedConnectorsHost } from "../components/ScopedConnectorsHost.ts"
import { TeamChatImportHost } from "../components/TeamChatImportHost.ts"
import { TeamSlackAgentHost } from "../components/TeamSlackAgentHost.ts"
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

// ---------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------

export const TEAMS_PERSONAL_NODE_ID = "personal"
const teamNodeId = (id: string): string => `team:${id}`
const memberNodeId = (id: string): string => `member:${id}`
const sentNodeId = (id: string): string => `sent:${id}`
const invitedNodeId = (id: string): string => `invited:${id}`

export const canManageAppTeamRole = (role: string): boolean => role === "owner" || role === "admin"

const roleLabel = (role: string): string =>
  role === "owner" ? "Owner" : role === "admin" ? "Admin" : role === "viewer" ? "Viewer" : "Member"

const ROLE_ITEMS = [
  { value: "member", label: "Member" },
  { value: "admin", label: "Admin" },
  { value: "viewer", label: "Viewer" }
] as const

const PLAN_ITEMS = [
  { value: "free", label: "Free" },
  { value: "pro", label: "Pro" },
  { value: "enterprise", label: "Enterprise" }
] as const

interface MapTeam<Msg> {
  readonly id: string
  readonly name: string
  readonly role: string
  readonly memberCount: number
  readonly projectCount: number
  readonly description: string
  readonly plan: string
  readonly isPublic: boolean
  /** The team's public page, when it has one. */
  readonly publicHref?: string | undefined
  /** More `···` items: panels only this surface has. */
  readonly more?: ReadonlyArray<SplineGraphInspectorMenuItem<Msg>> | undefined
}

interface MapMember {
  readonly accountId: string
  readonly name: string
  readonly email: string | null
  readonly role: string
}

interface MapInvite {
  readonly id: string
  readonly teamName: string
  readonly email: string
  readonly role: string
}

interface TeamsMapOptions<Msg> {
  readonly key: string
  readonly prefix: string
  readonly activeTeamId: string | null
  readonly teams: ReadonlyArray<MapTeam<Msg>>
  /** The open team: the one whose people are drawn. */
  readonly openTeamId: string | null
  readonly members: ReadonlyArray<MapMember>
  /** Invitations the open team sent that nobody has answered. */
  readonly sent: ReadonlyArray<MapInvite>
  /** Invitations to you. */
  readonly invited: ReadonlyArray<MapInvite>
  /** Your role in the open team. */
  readonly openTeamRole: string | null
  readonly state: TeamsMapState
  readonly busy: boolean
  readonly onState: (state: TeamsMapState) => Msg
  readonly onUse: (teamId: string | null) => Msg
  readonly onEdit: (teamId: string) => Msg
  readonly onArchive: (teamId: string) => Msg
  readonly onInvite: (teamId: string) => Msg
  readonly onMemberRole: (accountId: string, role: string) => Msg
  readonly onRemoveMember: (accountId: string) => Msg
  readonly onRevoke: (inviteId: string) => Msg
  readonly onAccept: (inviteId: string) => Msg
  readonly corner: UiSlot<Msg>
}

interface Inspected<Msg> {
  readonly name: string
  readonly facts: ReadonlyArray<string | null>
  readonly summary?: string | undefined
  readonly action?: { readonly label: string; readonly done?: boolean; readonly disabled?: boolean; readonly onPress?: Msg } | undefined
  readonly link?: { readonly label: string; readonly href: string; readonly testId?: string } | undefined
  readonly menu?: ReadonlyArray<SplineGraphInspectorMenuItem<Msg>> | undefined
  readonly details?: ReadonlyArray<SplineGraphInspectorDetail> | undefined
}

/** The Teams graph and the inspector of its selected node. */
const teamsMap = <Msg>(h: Html.H<Msg>, options: TeamsMapOptions<Msg>): UiSlot<Msg> => {
  const p = options.prefix
  const state = options.state
  const openTeam = options.teams.find((team) => team.id === options.openTeamId)
  const canManageOpen = options.openTeamRole !== null && canManageAppTeamRole(options.openTeamRole)
  const inspected = new Map<string, Inspected<Msg>>()
  const nodes: Array<SplineGraphNode> = []
  const edges: Array<SplineGraphEdge> = []
  const use = (active: boolean, teamId: string | null) =>
    active
      ? { label: "In use", done: true, disabled: true }
      : { label: "Use", onPress: options.onUse(teamId), disabled: options.busy }

  const personalActive = options.activeTeamId === null
  nodes.push({
    id: TEAMS_PERSONAL_NODE_ID,
    label: "Personal",
    kind: "person",
    ring: personalActive ? "current" : "idle",
    stateLabel: personalActive ? "In use" : "Just you"
  })
  inspected.set(TEAMS_PERSONAL_NODE_ID, {
    name: "Personal",
    facts: ["Just you"],
    action: use(personalActive, null)
  })

  for (const team of options.teams) {
    const id = teamNodeId(team.id)
    const active = options.activeTeamId === team.id
    const manage = canManageAppTeamRole(team.role)
    nodes.push({
      id,
      label: team.name,
      kind: "thing",
      ring: active ? "current" : "idle",
      stateLabel: active ? "In use" : roleLabel(team.role)
    })
    edges.push({ from: TEAMS_PERSONAL_NODE_ID, to: id })
    inspected.set(id, {
      name: team.name,
      facts: [
        count(team.memberCount, "member", "members"),
        roleLabel(team.role),
        count(team.projectCount, "project", "projects"),
        team.isPublic ? "Public" : null
      ],
      action: use(active, team.id),
      link: team.publicHref !== undefined
        ? { label: "Open page", href: team.publicHref, testId: `${p}-public-link-${team.id}` }
        : undefined,
      menu: [
        ...(manage
          ? [
            { value: "invite", label: "Invite", testId: `${p}-invite-${team.id}`, onPick: options.onInvite(team.id) },
            { value: "edit", label: "Edit", testId: `${p}-edit-${team.id}`, onPick: options.onEdit(team.id) }
          ]
          : []),
        ...(team.more ?? []),
        ...(manage
          ? [{
            value: "archive",
            label: "Archive",
            danger: true,
            disabled: options.busy,
            testId: `${p}-archive-${team.id}`,
            onPick: options.onArchive(team.id)
          }]
          : [])
      ],
      details: [
        ...(team.description.trim().length > 0 ? [{ label: "About", value: team.description.trim() }] : []),
        { label: "Plan", value: PLAN_ITEMS.find((plan) => plan.value === team.plan)?.label ?? team.plan }
      ]
    })
  }

  if (openTeam !== undefined) {
    const from = teamNodeId(openTeam.id)
    for (const member of options.members) {
      const id = memberNodeId(member.accountId)
      // An owner changes anyone. An admin changes everyone but owners.
      const canEdit = canManageOpen && (options.openTeamRole === "owner" || member.role !== "owner")
      const roles = options.openTeamRole === "owner"
        ? [{ value: "owner", label: "Owner" }, ...ROLE_ITEMS]
        : ROLE_ITEMS
      nodes.push({
        id,
        label: member.name,
        kind: "person",
        quiet: true,
        group: openTeam.id,
        stateLabel: roleLabel(member.role)
      })
      edges.push({ from, to: id })
      inspected.set(id, {
        name: member.name,
        facts: [roleLabel(member.role), member.email !== member.name ? member.email : null, openTeam.name],
        menu: canEdit
          ? [
            ...roles
              .filter((role) => role.value !== member.role)
              .map((role) => ({
                value: `role-${role.value}`,
                label: `Make ${role.label.toLowerCase()}`,
                disabled: options.busy,
                testId: `${p}-member-role-${role.value}-${member.accountId}`,
                onPick: options.onMemberRole(member.accountId, role.value)
              })),
            {
              value: "remove",
              label: "Remove",
              danger: true,
              disabled: options.busy,
              testId: `${p}-member-remove-${member.accountId}`,
              onPick: options.onRemoveMember(member.accountId)
            }
          ]
          : []
      })
    }
    for (const invite of options.sent) {
      const id = sentNodeId(invite.id)
      nodes.push({
        id,
        label: invite.email,
        kind: "person",
        quiet: true,
        ring: "warn",
        group: openTeam.id,
        stateLabel: "Invited"
      })
      edges.push({ from, to: id })
      inspected.set(id, {
        name: invite.email,
        facts: [roleLabel(invite.role), openTeam.name],
        summary: "Invited",
        action: canManageOpen
          ? { label: "Revoke", onPress: options.onRevoke(invite.id), disabled: options.busy }
          : undefined
      })
    }
  }

  for (const invite of options.invited) {
    const id = invitedNodeId(invite.id)
    nodes.push({ id, label: invite.teamName, kind: "thing", ring: "warn", stateLabel: "Invited" })
    edges.push({ from: TEAMS_PERSONAL_NODE_ID, to: id })
    inspected.set(id, {
      name: invite.teamName,
      facts: [roleLabel(invite.role)],
      summary: "Invited",
      action: { label: "Join", onPress: options.onAccept(invite.id), disabled: options.busy }
    })
  }

  const selectedNode = nodes.find((node) => node.id === state.graph.selectedId)
  const selected = selectedNode !== undefined ? inspected.get(selectedNode.id) : undefined
  const facts = (selected?.facts ?? []).filter((fact): fact is string => fact !== null).slice(0, 4)
  return SplineGraph(h, {
    label: "Teams",
    nodes,
    edges,
    rootId: TEAMS_PERSONAL_NODE_ID,
    compact: narrowViewport(),
    fitWidth: graphFitWidth(),
    state: state.graph,
    // A new selection starts with its details closed.
    onState: (graph: SplineGraphState) =>
      options.onState({
        ...state,
        graph,
        detailsOpen: graph.selectedId === state.graph.selectedId ? state.detailsOpen : false
      }),
    corner: options.corner,
    inspector: selected !== undefined && selectedNode !== undefined
      ? SplineGraphInspector(h, {
        key: `${options.key}-inspector-${selectedNode.id}`,
        card: {
          name: selected.name,
          ring: splineGraphInspectorRing(selectedNode),
          bullets: facts as unknown as readonly [string],
          summary: selected.summary,
          action: selected.action
        },
        link: selected.link,
        menu: selected.menu,
        details: selected.details,
        detailsOpen: state.detailsOpen,
        onDetailsOpen: (open) => options.onState({ ...state, detailsOpen: open }),
        testId: `${p}-map-inspector`
      })
      : undefined,
    testId: `${p}-map`
  })
}

/** The `+` in the corner of the map. */
const addMenu = <Msg>(
  h: Html.H<Msg>,
  options: {
    readonly key: string
    readonly prefix: string
    readonly busy: boolean
    /** Null when you can invite to no team. */
    readonly onInvite: Msg | null
    readonly onNewTeam: Msg
    readonly onRefresh: Msg | null
  }
): UiSlot<Msg> =>
  Menu(h, {
    key: options.key,
    props: {
      triggerLabel: "Add",
      iconOnly: true,
      triggerIcon: "plus",
      triggerVariant: "outline",
      triggerSize: "sm",
      align: "end",
      disabled: options.busy,
      testId: `${options.prefix}-add`,
      items: [
        ...(options.onInvite !== null
          ? [{ value: "invite", label: "Invite", icon: "user-plus" as const, testId: `${options.prefix}-invite-btn` }]
          : []),
        { value: "team", label: "Team", icon: "users" as const, testId: `${options.prefix}-new-btn` },
        ...(options.onRefresh !== null
          ? [{
            value: "refresh",
            label: "Refresh",
            icon: "refresh" as const,
            separatorBefore: true,
            testId: `${options.prefix}-refresh-btn`
          }]
          : [])
      ]
    },
    onEmit: {
      Picked: ({ value }) =>
        value === "invite"
          ? (options.onInvite ?? undefined)
          : value === "refresh"
          ? (options.onRefresh ?? undefined)
          : options.onNewTeam
    }
  })

interface TeamSheetOptions<Msg> {
  readonly key: string
  readonly prefix: string
  readonly open: boolean
  readonly isNew: boolean
  readonly name: string
  readonly description: string
  /** Plan, visibility and defaults, behind `Advanced`. */
  readonly advanced: ReadonlyArray<SheetSelect<Msg>>
  readonly advancedOpen: boolean
  readonly onAdvancedOpen: (open: boolean) => Msg
  readonly saving: boolean
  readonly error: string | null
  readonly onClose: Msg
  readonly onName: (value: string) => Msg
  readonly onDescription: (value: string) => Msg
  readonly onSave: Msg
}

/** The sheet that creates or edits a team: a name and a line about it, then `Advanced`. */
const teamSheet = <Msg>(h: Html.H<Msg>, options: TeamSheetOptions<Msg>): UiSlot<Msg> => {
  const p = options.prefix
  return Dialog(h, {
    key: options.key,
    open: options.open,
    onClose: options.onClose,
    title: options.isNew ? "New team" : "Edit team",
    size: "sm",
    testId: `${p}-form`,
    children: h.div.class("flex flex-col gap-4").children(
      sheetError(h, options.error, `${p}-form-error`),
      h.label.class("flex flex-col gap-1.5").children(
        h.span.class("text-xs text-secondary").children("Name"),
        Input(h, {
          value: options.name,
          placeholder: "Design",
          size: "sm",
          ariaLabel: "Name",
          testId: `${p}-name-input`,
          onInput: options.onName
        })
      ),
      h.label.class("flex flex-col gap-1.5").children(
        h.span.class("text-xs text-secondary").children("About"),
        Input(h, {
          value: options.description,
          placeholder: "What the team makes",
          size: "sm",
          ariaLabel: "About",
          testId: `${p}-description-input`,
          onInput: options.onDescription
        })
      ),
      Advanced(h, {
        key: `${options.key}-advanced`,
        open: options.advancedOpen,
        onOpenChange: options.onAdvancedOpen,
        testId: `${p}-advanced`,
        children: h.div.class("flex flex-col gap-4 pt-2").children(
          ...options.advanced.map((field) => sheetSelect(h, `${options.key}-${field.testId}`, field))
        )
      }),
      Button(h, {
        color: "primary",
        variant: "solid",
        size: "sm",
        block: true,
        loading: options.saving,
        disabled: options.saving || options.name.trim().length === 0,
        attrs: { "data-testid": `${p}-save-btn` },
        onClick: options.onSave,
        children: "Save"
      })
    )
  })
}

interface InviteSheetOptions<Msg> {
  readonly key: string
  readonly prefix: string
  readonly open: boolean
  /** The teams you can invite to. One team hides the choice. */
  readonly teams: ReadonlyArray<{ readonly value: string; readonly label: string }>
  readonly teamId: string | null
  readonly email: string
  readonly role: string
  readonly sending: boolean
  readonly error: string | null
  readonly onClose: Msg
  readonly onTeam: (teamId: string) => Msg
  readonly onEmail: (value: string) => Msg
  readonly onRole: (value: string) => Msg
  readonly onSend: Msg
  readonly testIds: { readonly email: string; readonly role: string; readonly send: string }
}

/** The invite sheet: a team, an email and a role. */
const inviteSheet = <Msg>(h: Html.H<Msg>, options: InviteSheetOptions<Msg>): UiSlot<Msg> =>
  Dialog(h, {
    key: options.key,
    open: options.open,
    onClose: options.onClose,
    title: "Invite",
    size: "sm",
    testId: `${options.prefix}-invite-form`,
    children: h.div.class("flex flex-col gap-4").children(
      sheetError(h, options.error, `${options.prefix}-invite-error`),
      options.teams.length > 1 && options.teamId !== null
        ? sheetSelect(h, `${options.key}-team`, {
          label: "Team",
          value: options.teamId,
          items: options.teams,
          onPick: options.onTeam,
          testId: `${options.prefix}-invite-team-select`
        })
        : null,
      h.label.class("flex flex-col gap-1.5").children(
        h.span.class("text-xs text-secondary").children("Email"),
        Input(h, {
          value: options.email,
          type: "email",
          placeholder: "name@company.com",
          size: "sm",
          ariaLabel: "Email",
          testId: options.testIds.email,
          onInput: options.onEmail,
          onKeyDown: ({ key }) => (key === "Enter" ? options.onSend : undefined)
        })
      ),
      sheetSelect(h, `${options.key}-role`, {
        label: "Role",
        value: options.role,
        items: ROLE_ITEMS,
        onPick: options.onRole,
        testId: options.testIds.role
      }),
      Button(h, {
        color: "primary",
        variant: "solid",
        size: "sm",
        block: true,
        loading: options.sending,
        disabled: options.sending || !options.email.includes("@"),
        attrs: { "data-testid": options.testIds.send },
        onClick: options.onSend,
        children: "Invite"
      })
    )
  })

// ---------------------------------------------------------------------------
// The app pane (desktop and mobile shells)
// ---------------------------------------------------------------------------

export interface AppTeamsCallbacks<Msg> {
  readonly onRefresh: () => Msg
  readonly onMapChanged: (map: TeamsMapState) => Msg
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
  readonly onStartInvite: (teamId: string) => Msg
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
): UiSlot<Msg> => {
  const p = "app-team"
  const map = state.teamsMap
  const activeTeams = state.teams.filter((team) => team.status !== "archived")
  const openTeam = activeTeams.find((team) => team.id === state.inspectedTeamId) ??
    activeTeams.find((team) => team.id === state.activeTeamId) ??
    activeTeams[0] ??
    null
  const details = openTeam !== null && state.teamDetails?.teamId === openTeam.id ? state.teamDetails : null
  const manageable = activeTeams.filter((team) => canManageAppTeamRole(team.role))
  const inviteTeam = manageable.find((team) => team.id === openTeam?.id) ?? manageable[0] ?? null
  return mapPage(h, {
    testId: "app-teams-view",
    view: map.graph.view,
    status: [
      statusAlert(h, "danger", state.teamFormMode === "none" && !map.inviteOpen ? state.error : null, "app-teams-error"),
      statusAlert(h, "success", state.notice, "app-teams-notice")
    ],
    map: teamsMap(h, {
      key: "app-teams-map",
      prefix: p,
      activeTeamId: state.activeTeamId,
      teams: activeTeams.map((team) => ({
        id: team.id,
        name: team.name,
        role: team.role,
        memberCount: team.memberCount,
        projectCount: team.projectCount,
        description: team.description,
        plan: team.plan,
        isPublic: false
      })),
      openTeamId: openTeam?.id ?? null,
      members: (details?.members ?? []).map((member) => ({
        accountId: member.accountId,
        name: member.displayName || member.email || "Member",
        email: member.email,
        role: member.role
      })),
      sent: (details?.invitations ?? [])
        .filter((invite) => invite.status === "pending")
        .map((invite) => ({ id: invite.id, teamName: invite.teamName, email: invite.email, role: invite.role })),
      invited: state.pendingInvitations.map((invite) => ({
        id: invite.id,
        teamName: invite.teamName || "Team",
        email: invite.email,
        role: invite.role
      })),
      openTeamRole: openTeam?.role ?? null,
      state: map,
      busy: state.busy,
      onState: cb.onMapChanged,
      onUse: cb.onSelectActiveTeam,
      onEdit: cb.onStartEditTeam,
      onArchive: cb.onArchiveTeam,
      onInvite: cb.onStartInvite,
      onMemberRole: cb.onChangeMemberRole,
      onRemoveMember: cb.onRemoveMember,
      onRevoke: cb.onRevokeInvite,
      onAccept: cb.onAcceptInvite,
      corner: addMenu(h, {
        key: "app-teams-add",
        prefix: "app-teams",
        busy: state.busy,
        onInvite: inviteTeam !== null ? cb.onStartInvite(inviteTeam.id) : null,
        onNewTeam: cb.onStartCreateTeam(),
        onRefresh: cb.onRefresh()
      })
    }),
    sheets: [
      teamSheet(h, {
        key: "app-team-form",
        prefix: p,
        open: state.teamFormMode !== "none",
        isNew: state.teamFormMode !== "edit",
        name: state.teamDraftName,
        description: state.teamDraftDescription,
        advanced: [{
          label: "Plan",
          value: state.teamDraftPlan,
          items: PLAN_ITEMS,
          onPick: cb.onChangeTeamPlan,
          testId: "app-team-plan-select"
        }],
        advancedOpen: map.advancedOpen,
        onAdvancedOpen: (open) => cb.onMapChanged({ ...map, advancedOpen: open }),
        saving: state.busy,
        error: state.error,
        onClose: cb.onCancelTeamForm(),
        onName: cb.onChangeTeamName,
        onDescription: cb.onChangeTeamDescription,
        onSave: cb.onSubmitTeamForm()
      }),
      inviteSheet(h, {
        key: "app-team-invite",
        prefix: p,
        open: map.inviteOpen && inviteTeam !== null,
        teams: manageable.map((team) => ({ value: team.id, label: team.name })),
        teamId: inviteTeam?.id ?? null,
        email: state.teamInviteEmail,
        role: state.teamInviteRole,
        sending: state.busy,
        error: state.error,
        onClose: cb.onMapChanged({ ...map, inviteOpen: false }),
        onTeam: cb.onInspectTeam,
        onEmail: cb.onChangeInviteEmail,
        onRole: cb.onChangeInviteRole,
        onSend: cb.onSendInvite(),
        testIds: { email: "app-team-invite-email", role: "app-team-invite-role", send: "app-team-invite-send" }
      })
    ]
  })
}

// ---------------------------------------------------------------------------
// The web page
// ---------------------------------------------------------------------------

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

const TeamsPagePanel = Schema.Literals(["none", "slack", "connectors", "import"])

export const TeamsPageModel = Schema.Struct({
  map: TeamsMapState,
  panel: TeamsPagePanel,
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
    panel: TeamsPagePanel,
    teamId: Schema.NullOr(Schema.String),
    returnPath: Schema.String
  },
  ChangedMap: { map: TeamsMapState },
  OpenedPanel: { panel: TeamsPagePanel, teamId: Schema.String },
  ClosedPanel: {},
  OpenedInvite: { teamId: Schema.String },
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

const VISIBILITY_ITEMS = [
  { value: "private", label: "Private" },
  { value: "public", label: "Public" }
] as const

const toTeamVisibility = (raw: string): TeamVisibility =>
  raw === "public" ? "public" : "private"

const MODEL_ITEMS = [
  { value: "__default__", label: "Member default" },
  ...OA_DEFAULT_MODELS.map((m) => ({
    value: m.id,
    label: m.label,
    ...(m.disabled === true ? { disabled: true } : {})
  }))
] as const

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

const selectNode = (map: TeamsMapState, nodeId: string | null): TeamsMapState => ({
  ...map,
  graph: { ...map.graph, selectedId: nodeId, focusedId: nodeId },
  detailsOpen: false
})

const teamsLocationQuerySubscription = Subscription.make(
  "openagents/TeamsPageLocationQuery",
  Stream.callback<typeof TeamsPageMessage.Type>((queue) =>
    Effect.sync(() => {
      if (typeof window === "undefined") return
      const search = window.location.search || ""
      const params = new URLSearchParams(search)
      const rawTab = (params.get("tab") ?? "").trim()
      const teamId = (params.get("team") ?? "").trim()
      const panel: typeof TeamsPagePanel.Type =
        rawTab === "slack" ? "slack" : rawTab === "connectors" ? "connectors" : rawTab === "import" ? "import" : "none"
      const returnPath = `/teams${search}`
      Queue.offerUnsafe(
        queue,
        TeamsPageMessage.InitializedLocation({
          panel,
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
    map: TEAMS_MAP_INITIAL_STATE,
    panel: "none" as const,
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
    InitializedLocation: ($, { panel, returnPath, teamId }) =>
      $.evolve({
        returnPath,
        panel,
        ...(teamId !== null
          ? { inspectedTeamId: teamId, map: selectNode($.model.map, teamNodeId(teamId)) }
          : {})
      }),

    // Selecting a team opens it: its people are drawn around it.
    ChangedMap: ($, { map }) => {
      const teamId = teamIdOfNode(map.graph.selectedId)
      return $.evolve({
        map,
        ...(teamId !== null && teamId !== $.model.inspectedTeamId ? { inspectedTeamId: teamId } : {})
      })
    },

    OpenedPanel: ($, { panel, teamId }) => $.evolve({ panel, inspectedTeamId: teamId }),

    ClosedPanel: ($) => $.evolve({ panel: "none" }),

    OpenedInvite: ($, { teamId }) =>
      $.evolve({
        inspectedTeamId: teamId,
        map: { ...$.model.map, inviteOpen: true },
        error: null,
        notice: null
      }),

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
        notice: null
      }).emit(TeamsPageEmit.SelectedTeam({ teamId })),

    InspectedTeam: ($, { teamId }) =>
      $.evolve({
        inspectedTeamId: teamId,
        creating: false,
        editingTeamId: null,
        detailsRefresh: $.model.detailsRefresh + 1,
        error: null,
        notice: null
      }),

    StartedCreate: ($) =>
      $.evolve({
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
        return $.evolve({ error: "Add a name." })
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
        map: selectNode($.model.map, teamNodeId(result.team.id)),
        detailsRefresh: $.model.detailsRefresh + 1,
        error: null,
        notice: `Saved ${result.team.name}.`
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
        map: selectNode($.model.map, null),
        error: null,
        notice: `Archived ${result.team.name}.`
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
        return $.evolve({ error: "Pick a team first." })
      }
      if (email.length === 0 || !email.includes("@")) {
        return $.evolve({ error: "Add an email." })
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
      // The email can fail after the invitation is saved. Say so, and where to accept.
      const sent = result.emailDelivered !== false
      const notice = result.kind === "added"
        ? sent ? `Added ${result.email}.` : `Added ${result.email}. Email failed.`
        : sent
        ? `Invited ${result.email}.`
        : `Invited ${result.email}. Email failed; join at openagents.com/teams.`
      return $.evolve({
        busy: false,
        inviteEmail: "",
        map: { ...$.model.map, inviteOpen: false },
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
              message: "Role changed."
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
              message: "Member removed."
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
        inspectedTeamId: result.team.id,
        map: selectNode($.model.map, teamNodeId(result.team.id)),
        detailsRefresh: $.model.detailsRefresh + 1,
        error: null,
        notice: `Joined ${result.team.name}.`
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
        map: selectNode($.model.map, null),
        notice: "Invitation revoked."
      }).emit(TeamsPageEmit.ChangedTeams({}))
    }
  },
  view: (h, model) => {
    const props = h.props
    const p = "team"
    const map = model.map
    const isFormOpen = model.creating || model.editingTeamId !== null
    const openTeamId = resolveInspectedTeamId(props, model)
    const openTeam = props.teams.find((team) => team.id === openTeamId) ?? null
    const detailsRes = h.queries.details
    const details = AsyncResult.isSuccess(detailsRes) && detailsRes.value?.team.id === openTeamId
      ? detailsRes.value
      : null
    const openTeamRole = details?.currentUserRole ?? openTeam?.role ?? null
    const manageable = props.teams.filter((team) => canManageTeamRole(team.role))
    const inviteTeam = manageable.find((team) => team.id === openTeamId) ?? manageable[0] ?? null
    const editingTeam = model.editingTeamId
      ? props.teams.find((team) => team.id === model.editingTeamId) ?? null
      : null
    const needsLogin = props.cloudState === "unauthenticated" && props.teams.length === 0
    const sheetOpen = isFormOpen || map.inviteOpen
    const teamEnvs = editingTeam !== null
      ? filterEnvironmentsForContext({
        environments: props.environments ?? [],
        activeTeamId: editingTeam.id,
        teams: props.teams,
        includeEnvId: editingTeam.defaultEnvironmentId ?? null
      })
      : []

    return mapPage(h, {
      testId: "teams-page",
      view: map.graph.view,
      status: [
        statusAlert(h, "danger", sheetOpen ? null : model.error, "teams-error"),
        statusAlert(h, "success", model.notice, "teams-notice"),
        props.cloudState === "offline"
          ? Alert(h, {
            color: "warning",
            variant: "soft",
            description: props.cloudError || "Can't reach OpenAgents. Local chats still work.",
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
        needsLogin
          ? Alert(h, {
            color: "info",
            variant: "soft",
            description: "Log in to see your teams.",
            actions: Button(h, {
              color: "primary",
              variant: "solid",
              size: "xs",
              attrs: { "data-testid": "teams-signin-btn" },
              onClick: TeamsPageMessage.ClickedSignIn(),
              children: "Log in"
            }),
            attrs: { "data-testid": "teams-signin-state" }
          })
          : null
      ],
      map: teamsMap<TeamsPageMessage>(h, {
        key: "teams-map",
        prefix: p,
        activeTeamId: props.activeTeamId,
        teams: props.teams.map((team) => ({
          id: team.id,
          name: team.name,
          role: team.role,
          memberCount: team.memberCount,
          projectCount: team.projectCount,
          description: team.description,
          plan: team.plan,
          isPublic: team.visibility === "public",
          publicHref: team.visibility === "public"
            ? (team.slug === "openagents" ? "/openagents" : `/p/${encodeURIComponent(team.slug)}`)
            : undefined,
          more: [
            {
              value: "import",
              label: "Import Chats",
              testId: `team-import-${team.id}`,
              onPick: TeamsPageMessage.OpenedPanel({ panel: "import", teamId: team.id })
            },
            {
              value: "slack",
              label: "Slack",
              testId: `team-slack-${team.id}`,
              onPick: TeamsPageMessage.OpenedPanel({ panel: "slack", teamId: team.id })
            },
            {
              value: "connectors",
              label: "Connectors",
              testId: `team-connectors-${team.id}`,
              onPick: TeamsPageMessage.OpenedPanel({ panel: "connectors", teamId: team.id })
            }
          ]
        })),
        openTeamId,
        members: (details?.members ?? []).map((member) => ({
          accountId: member.accountId,
          name: member.displayName || member.email || "Member",
          email: member.email,
          role: member.role
        })),
        sent: (details?.invitations ?? [])
          .filter((invite) => invite.status === "pending")
          .map((invite) => ({
            id: invite.id,
            teamName: invite.teamName ?? openTeam?.name ?? "Team",
            email: invite.email,
            role: invite.role
          })),
        invited: needsLogin ? [] : props.pendingInvitations.map((invite) => ({
          id: invite.id,
          teamName: invite.teamName || "Team",
          email: invite.email,
          role: invite.role
        })),
        openTeamRole,
        state: map,
        busy: model.busy,
        onState: (next) => TeamsPageMessage.ChangedMap({ map: next }),
        onUse: (teamId) => TeamsPageMessage.PickedActiveTeam({ teamId }),
        onEdit: (teamId) => TeamsPageMessage.StartedEdit({ teamId }),
        onArchive: (teamId) => TeamsPageMessage.ClickedArchiveTeam({ teamId }),
        onInvite: (teamId) => TeamsPageMessage.OpenedInvite({ teamId }),
        onMemberRole: (memberAccountId, role) =>
          TeamsPageMessage.ChangedMemberRole({ memberAccountId, role }),
        onRemoveMember: (memberAccountId) => TeamsPageMessage.ClickedRemoveMember({ memberAccountId }),
        onRevoke: (inviteId) => TeamsPageMessage.ClickedRevokeInvite({ inviteId }),
        onAccept: (inviteId) => TeamsPageMessage.ClickedAcceptInvite({ inviteId }),
        corner: addMenu(h, {
          key: "teams-add",
          prefix: p,
          busy: model.busy || needsLogin,
          onInvite: inviteTeam !== null ? TeamsPageMessage.OpenedInvite({ teamId: inviteTeam.id }) : null,
          onNewTeam: TeamsPageMessage.StartedCreate(),
          onRefresh: null
        })
      }),
      sheets: [
        teamSheet(h, {
          key: `team-sheet-${model.editingTeamId ?? "new"}`,
          prefix: p,
          open: isFormOpen,
          isNew: model.creating,
          name: model.draftName,
          description: model.draftDescription,
          advanced: [
            {
              label: "Plan",
              value: model.draftPlan,
              items: PLAN_ITEMS,
              onPick: (value) => TeamsPageMessage.UpdatedPlan({ value }),
              testId: "team-plan-select"
            },
            {
              label: "Who can see it",
              value: model.draftVisibility,
              items: VISIBILITY_ITEMS,
              onPick: (value) => TeamsPageMessage.UpdatedVisibility({ value }),
              testId: "team-visibility-select"
            },
            ...(editingTeam !== null
              ? [{
                label: "Model",
                value: model.draftDefaultModel,
                items: MODEL_ITEMS,
                onPick: (value: string) => TeamsPageMessage.UpdatedDefaultModel({ value }),
                testId: "team-model-select"
              }]
              : []),
            ...(editingTeam !== null && teamEnvs.length > 0
              ? [{
                label: "Sandbox",
                value: model.draftDefaultEnvId,
                items: [
                  { value: "__default__", label: "Member default" },
                  ...teamEnvs.map((env) => ({ value: env.id, label: env.name }))
                ],
                onPick: (value: string) => TeamsPageMessage.UpdatedDefaultEnvId({ value }),
                testId: "team-env-select"
              }]
              : [])
          ],
          advancedOpen: map.advancedOpen,
          onAdvancedOpen: (open) => TeamsPageMessage.ChangedMap({ map: { ...map, advancedOpen: open } }),
          saving: model.busy,
          error: model.error,
          onClose: TeamsPageMessage.CancelledForm(),
          onName: (value) => TeamsPageMessage.UpdatedName({ value }),
          onDescription: (value) => TeamsPageMessage.UpdatedDescription({ value }),
          onSave: TeamsPageMessage.SubmittedTeamForm()
        }),
        inviteSheet(h, {
          key: "team-invite",
          prefix: p,
          open: map.inviteOpen && inviteTeam !== null,
          teams: manageable.map((team) => ({ value: team.id, label: team.name })),
          teamId: inviteTeam?.id ?? null,
          email: model.inviteEmail,
          role: model.inviteRole,
          sending: model.busy,
          error: model.error,
          onClose: TeamsPageMessage.ChangedMap({ map: { ...map, inviteOpen: false } }),
          onTeam: (teamId) => TeamsPageMessage.InspectedTeam({ teamId }),
          onEmail: (value) => TeamsPageMessage.UpdatedInviteEmail({ value }),
          onRole: (value) => TeamsPageMessage.UpdatedInviteRole({ value }),
          onSend: TeamsPageMessage.ClickedInvite(),
          testIds: {
            email: "team-invite-email-input",
            role: "team-invite-role-select",
            send: "team-invite-submit-btn"
          }
        }),
        Dialog(h, {
          key: "team-panel",
          open: model.panel !== "none" && openTeam !== null,
          onClose: TeamsPageMessage.ClosedPanel(),
          title:
            model.panel === "slack"
              ? "Slack"
              : model.panel === "import"
                ? "Import Chats"
                : "Connectors",
          size: "lg",
          testId: "team-panel",
          children: openTeam === null
            ? h.div
            : model.panel === "import"
            ? TeamChatImportHost(h, {
              key: `team-chat-import-${openTeam.id}`,
              props: {
                teamId: openTeam.id,
                teamName: openTeam.name,
                members: (details?.members ?? []).map((m) => ({
                  accountId: m.accountId,
                  name: m.displayName || m.email || "Member",
                  email: m.email
                }))
              }
            })
            : model.panel === "slack"
            ? TeamSlackAgentHost(h, {
              key: `team-slack-agent-${openTeam.id}`,
              props: {
                teamId: openTeam.id,
                teamName: openTeam.name,
                canManage: openTeamRole !== null && canManageTeamRole(toRole(openTeamRole))
              }
            })
            : model.panel === "connectors"
            ? ScopedConnectorsHost(h, {
              key: `team-scoped-connectors-${openTeam.id}`,
              props: {
                scope: "team",
                scopeId: openTeam.id,
                scopeLabel: openTeam.name,
                returnTo: "/teams"
              }
            })
            : h.div
        })
      ]
    })
  }
})
