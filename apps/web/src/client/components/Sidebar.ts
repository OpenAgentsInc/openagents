import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import { isConversationRunning, isNonEmptyConversation } from "@openagentsinc/shared/turn-recovery.ts"
import { ProjectRecord, TeamSummary } from "@openagentsinc/shared/teams-projects.ts"
import {
  isThreadUnread,
  ThreadUndoToastState,
  UNDO_TOAST_DURATION_MS
} from "@openagentsinc/shared/thread-hygiene.ts"
import { AppUpdateState } from "@openagentsinc/shared/app-update.ts"
import { UsageSummary } from "@openagentsinc/shared/usage.ts"
import {
  filterSidebarConversations,
  OLDER_CHATS_PAGE_SIZE,
  partitionRecentChats
} from "@openagentsinc/shared/workspace-flags.ts"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import { Icon } from "@openagentsinc/ui/icons"
import { Button, Input, MoreMenu } from "@openagentsinc/ui/primitives"
import {
  AccountMenuAction,
  formatSidebarConversationTitle,
  formatSidebarRelativeAge,
  getAccountInitials,
  meaningfulWorkspaceName,
  Sidebar as KitSidebar,
  SidebarAccountMenu,
  SidebarProfileRow,
  type SidebarProjectFolder,
  type SidebarThread
} from "@openagentsinc/ui/workbench"
import {
  CommandAck,
  UpdateConversationMetaCommand
} from "../commands/SessionCommands.ts"
import { ConversationsStreamQuery } from "../queries/WorkspaceQueries.ts"

const RunThreadHygienePostCmd = Command.make(
  "sidebar/RunThreadHygienePost",
  {
    args: {
      url: Schema.String,
      bodyJson: Schema.String
    },
    mode: "queue"
  },
  ({ url, bodyJson }) =>
    Effect.promise(async (): Promise<CommandAck> => {
      try {
        const res = await fetch(url, {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          credentials: "same-origin",
          body: bodyJson
        })
        if (!res.ok) {
          const text = await res.text().catch(() => "")
          return CommandAck.Failed({ message: text.slice(0, 180) || `HTTP ${res.status}` })
        }
        return CommandAck.Ok()
      } catch (err) {
        return CommandAck.Failed({ message: err instanceof Error ? err.message : String(err) })
      }
    })
)

const FocusSidebarSearchCmd = Command.make(
  "sidebar/FocusSearch",
  { mode: "switch" },
  () =>
    Effect.sync(() => {
      if (typeof document !== "undefined") {
        const apply = () => {
          const el = document.querySelector<HTMLInputElement>('[data-testid="sidebar-search"]')
          el?.focus()
        }
        apply()
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(apply)
      }
      return SidebarMessage.Noop()
    })
)

export const SidebarProps = Schema.Struct({
  activeSessionId: Schema.String,
  activeSessionRunning: Schema.optional(Schema.NullOr(Schema.Boolean)),
  activeSessionTitle: Schema.optional(Schema.String),
  activeSessionHasMessages: Schema.optional(Schema.Boolean),
  activeSessionTeamId: Schema.optional(Schema.NullOr(Schema.String)),
  activeConversationArchived: Schema.optional(Schema.Boolean),
  activeRouteTag: Schema.optional(Schema.String),
  refreshNonce: Schema.Number,
  searchOpen: Schema.optional(Schema.Boolean),
  activeTeamId: Schema.optional(Schema.NullOr(Schema.String)),
  teamContextResolved: Schema.optional(Schema.Boolean),
  activeProjectId: Schema.optional(Schema.NullOr(Schema.String)),
  teams: Schema.optional(Schema.Array(TeamSummary)),
  projects: Schema.optional(Schema.Array(ProjectRecord)),
  workosEnabled: Schema.optional(Schema.Boolean),
  authChecked: Schema.optional(Schema.Boolean),
  userLabel: Schema.optional(Schema.String),
  userEmail: Schema.optional(Schema.NullOr(Schema.String)),
  signedIn: Schema.optional(Schema.Boolean),
  theme: Schema.optional(Schema.Literals(["dark", "light"])),
  creditsBadge: Schema.optional(Schema.NullOr(Schema.String)),
  appVersion: Schema.optional(Schema.NullOr(Schema.String)),
  isDesktop: Schema.optional(Schema.Boolean),
  usageSummary: Schema.optional(Schema.NullOr(UsageSummary)),
  creditsMicros: Schema.optional(Schema.NullOr(Schema.Number)),
  creditsLoaded: Schema.optional(Schema.Boolean),
  webUpdate: Schema.optional(Schema.NullOr(AppUpdateState))
})
export type SidebarProps = typeof SidebarProps.Type

export const SidebarModel = Schema.Struct({
  search: Schema.String,
  searchOpen: Schema.Boolean,
  expandedProjectIds: Schema.Array(Schema.String),
  renamingId: Schema.NullOr(Schema.String),
  renameDraft: Schema.String,
  optimisticArchivedIds: Schema.Array(Schema.String),
  optimisticTitles: Schema.Record(Schema.String, Schema.String),
  localRefresh: Schema.Number,
  olderRevealed: Schema.Number,
  error: Schema.NullOr(Schema.String)
})
export type SidebarModel = typeof SidebarModel.Type

export const SidebarMessage = UiSchema.TaggedEnum({
  Noop: {},
  UpdatedSearch: { value: Schema.String },
  ToggledSearch: {},
  ClickedNew: {},
  ClickedNewInProject: { projectId: Schema.String },
  ToggledProjectFolder: { projectId: Schema.String },
  ClickedSelect: { id: Schema.String },
  ClickedPin: { id: Schema.String, title: Schema.String, pinned: Schema.Boolean },
  StartedRename: { id: Schema.String, title: Schema.String },
  UpdatedRenameDraft: { value: Schema.String },
  SubmittedRename: {},
  CancelledRename: {},
  ClickedArchive: { id: Schema.String, title: Schema.String },
  SettledMeta: { result: CommandAck },
  ClickedDesktopSignIn: {},
  PickedTeamContext: { value: Schema.String },
  ClickedLoadMoreOlder: {},
  ClickedMesh: {},
  ClickedDocs: { teamId: Schema.String },
  PickedAccountMenuAction: { action: AccountMenuAction },
  ClickedReloadForWebUpdate: {}
})
export type SidebarMessage = typeof SidebarMessage.Type

export const SidebarEmit = UiSchema.TaggedEnum({
  SelectedConversation: { id: Schema.String },
  RequestedNewConversation: { projectId: Schema.optional(Schema.NullOr(Schema.String)) },
  SelectedTeam: { teamId: Schema.NullOr(Schema.String) },
  ToggledSearch: { open: Schema.Boolean },
  PerformedUndoableAction: { toast: ThreadUndoToastState },
  RequestedDesktopSignIn: {},
  RequestedOpenMesh: {},
  RequestedOpenTeamDocs: { teamId: Schema.String },
  RequestedOpenSettings: {},
  RequestedOpenPrivacy: {},
  RequestedOpenCredits: {},
  RequestedReloadForWebUpdate: {},
  RequestedSignOut: {}
})
export type SidebarEmit = typeof SidebarEmit.Type

const PERSONAL_VALUE = "__personal__"

const formatTitle = (conv: { readonly id: string; readonly title: string }): string =>
  formatSidebarConversationTitle(conv)

const formatRelativeAge = (updatedAtMs: number): string => formatSidebarRelativeAge(updatedAtMs)

export interface SessionMetaContext {
  readonly projectsById: ReadonlyMap<string, string>
  readonly teamsById: ReadonlyMap<string, string>
  readonly activeTeamName?: string | null | undefined
}

export const formatSessionContextLabel = (
  conv: Pick<ConversationSummary, "id" | "teamId" | "projectId" | "workspace">,
  ctx: SessionMetaContext
): string => {
  const projectName = conv.projectId ? (ctx.projectsById.get(conv.projectId)?.trim() ?? "") : ""
  const teamName = conv.teamId ? (ctx.teamsById.get(conv.teamId)?.trim() ?? "") : ""
  if (teamName.length > 0 && projectName.length > 0) {
    return teamName === projectName ? projectName : `${teamName} / ${projectName}`
  }
  if (projectName.length > 0) return projectName
  if (teamName.length > 0) return teamName
  const ws = meaningfulWorkspaceName(conv.workspace, conv.id)
  if (ws.length > 0) return ws
  const activeOrg = ctx.activeTeamName?.trim() ?? ""
  return activeOrg.length > 0 ? activeOrg : "Personal"
}

export const formatSessionMeta = (
  conv: Pick<ConversationSummary, "id" | "teamId" | "projectId" | "workspace" | "sourceDevice" | "updatedAtMs">,
  ctx: SessionMetaContext
): string => {
  const parts: Array<string> = []
  const age = formatRelativeAge(conv.updatedAtMs)
  if (age.length > 0) parts.push(age)
  const contextLabel = formatSessionContextLabel(conv, ctx)
  if (contextLabel.length > 0) parts.push(contextLabel)
  if (conv.sourceDevice.trim().length > 0 && conv.sourceDevice !== "web") {
    parts.push(conv.sourceDevice)
  }
  return parts.length > 0 ? parts.join(" · ") : "Personal"
}

const makeUndoToast = (params: {
  readonly conversationId: string
  readonly title: string
  readonly action: ThreadUndoToastState["action"]
  readonly label: string
  readonly previousPinned?: boolean | undefined
  readonly previousArchived?: boolean | undefined
}): ThreadUndoToastState => {
  const now = Date.now()
  return {
    id: `undo-${params.conversationId}-${now}`,
    conversationId: params.conversationId,
    title: params.title,
    action: params.action,
    label: params.label,
    ...(params.previousPinned !== undefined ? { previousPinned: params.previousPinned } : {}),
    ...(params.previousArchived !== undefined ? { previousArchived: params.previousArchived } : {}),
    createdAtMs: now,
    expiresAtMs: now + UNDO_TOAST_DURATION_MS
  }
}

export const Sidebar = Html.component({
  name: "Sidebar",
  props: SidebarProps,
  model: SidebarModel,
  message: SidebarMessage,
  events: SidebarEmit,
  queries: {
    conversations: {
      query: ConversationsStreamQuery,
      args: ({ props, model }) =>
        props.teamContextResolved === false
          ? undefined
          : {
              archived: false,
              refresh: props.refreshNonce + model.localRefresh,
              teamId: props.activeTeamId ?? null,
              projectId: null
            }
    }
  }
}).make({
  init: () => ({
    search: "",
    searchOpen: false,
    expandedProjectIds: [],
    renamingId: null,
    renameDraft: "",
    optimisticArchivedIds: [],
    optimisticTitles: {},
    localRefresh: 0,
    olderRevealed: 0,
    error: null
  }),
  update: {
    Noop: ($) => $.model,
    UpdatedSearch: ($, { value }) => $.evolve({ search: value }),
    ToggledSearch: ($) => {
      const currentlyOpen = $.props.searchOpen === true || $.model.searchOpen || $.model.search.length > 0
      if (currentlyOpen) {
        return $.evolve({ searchOpen: false, search: "" }).emit(
          SidebarEmit.ToggledSearch({ open: false })
        )
      }
      return $.evolve({ searchOpen: true })
        .emit(SidebarEmit.ToggledSearch({ open: true }))
        .run(FocusSidebarSearchCmd.make())
    },
    ClickedNew: ($) =>
      $.evolve({ error: null }).emit(SidebarEmit.RequestedNewConversation({})),
    ClickedNewInProject: ($, { projectId }) =>
      $.evolve({
        error: null,
        expandedProjectIds: $.model.expandedProjectIds.includes(projectId)
          ? $.model.expandedProjectIds
          : [...$.model.expandedProjectIds, projectId]
      }).emit(SidebarEmit.RequestedNewConversation({ projectId })),
    ToggledProjectFolder: ($, { projectId }) =>
      $.evolve({
        expandedProjectIds: $.model.expandedProjectIds.includes(projectId)
          ? $.model.expandedProjectIds.filter((id) => id !== projectId)
          : [...$.model.expandedProjectIds, projectId]
      }),
    ClickedSelect: ($, { id }) =>
      $.emit(SidebarEmit.SelectedConversation({ id })).run(
        Command.map(
          RunThreadHygienePostCmd.make({
            url: `/api/sessions/${encodeURIComponent(id)}/read`,
            bodyJson: JSON.stringify({ unread: false })
          }),
          (result) => SidebarMessage.SettledMeta({ result })
        )
      ),
    ClickedPin: ($, { id, title, pinned }) =>
      $.evolve({ error: null })
        .emit(
          SidebarEmit.PerformedUndoableAction({
            toast: makeUndoToast({
              conversationId: id,
              title,
              action: pinned ? "unpin" : "pin",
              label: `${pinned ? "Unpinned" : "Pinned"} "${title}"`,
              previousPinned: pinned
            })
          })
        )
        .run(
          Command.map(
            UpdateConversationMetaCommand.make({ id, pinned: !pinned }),
            (result) => SidebarMessage.SettledMeta({ result })
          )
        ),
    StartedRename: ($, { id, title }) =>
      $.evolve({ renamingId: id, renameDraft: title, error: null }),
    UpdatedRenameDraft: ($, { value }) => $.evolve({ renameDraft: value }),
    SubmittedRename: ($) => {
      const id = $.model.renamingId
      const trimmed = $.model.renameDraft.trim()
      if (!id || trimmed.length === 0) {
        return $.evolve({ renamingId: null, renameDraft: "" })
      }
      return $.evolve({
        renamingId: null,
        renameDraft: "",
        optimisticTitles: { ...$.model.optimisticTitles, [id]: trimmed }
      }).run(
        Command.map(
          UpdateConversationMetaCommand.make({ id, title: trimmed }),
          (result) => SidebarMessage.SettledMeta({ result })
        )
      )
    },
    CancelledRename: ($) => $.evolve({ renamingId: null, renameDraft: "" }),
    ClickedArchive: ($, { id, title }) =>
      $.evolve({
        error: null,
        optimisticArchivedIds: $.model.optimisticArchivedIds.includes(id)
          ? $.model.optimisticArchivedIds
          : [...$.model.optimisticArchivedIds, id]
      })
        .emit(
          SidebarEmit.PerformedUndoableAction({
            toast: makeUndoToast({
              conversationId: id,
              title,
              action: "archive",
              label: `Archived "${title}"`,
              previousArchived: false
            })
          })
        )
        .run(
          Command.map(
            UpdateConversationMetaCommand.make({ id, archived: true }),
            (result) => SidebarMessage.SettledMeta({ result })
          )
        ),
    SettledMeta: ($, { result }) =>
      result._tag === "Ok"
        ? $.evolve({ localRefresh: $.model.localRefresh + 1, error: null })
        : $.evolve({ error: result.message, optimisticArchivedIds: [] }),
    ClickedDesktopSignIn: ($) => $.emit(SidebarEmit.RequestedDesktopSignIn()),
    PickedTeamContext: ($, { value }) =>
      $.emit(
        SidebarEmit.SelectedTeam({
          teamId: value === PERSONAL_VALUE ? null : value
        })
      ),
    ClickedLoadMoreOlder: ($) =>
      $.evolve({ olderRevealed: $.model.olderRevealed + OLDER_CHATS_PAGE_SIZE }),
    ClickedMesh: ($) => $.emit(SidebarEmit.RequestedOpenMesh()),
    ClickedDocs: ($, { teamId }) => $.emit(SidebarEmit.RequestedOpenTeamDocs({ teamId })),
    PickedAccountMenuAction: ($, { action }) => {
      switch (action) {
        case "billing":
        case "credits":
          return $.emit(SidebarEmit.RequestedOpenCredits())
        case "privacy":
          return $.emit(SidebarEmit.RequestedOpenPrivacy())
        case "version":
          return $.props.webUpdate?.status === "available"
            ? $.emit(SidebarEmit.RequestedReloadForWebUpdate())
            : $.emit(SidebarEmit.RequestedOpenSettings())
        case "settings":
          return $.emit(SidebarEmit.RequestedOpenSettings())
        case "sign-out":
          return $.emit(SidebarEmit.RequestedSignOut())
        case "sign-in":
          return $.emit(SidebarEmit.RequestedDesktopSignIn())
        case "environments":
        case "teams":
          return $.model
      }
    },
    ClickedReloadForWebUpdate: ($) => $.emit(SidebarEmit.RequestedReloadForWebUpdate())
  },
  view: (h, model) => {
    const activeId = h.props.activeSessionId
    const activeRunning = h.props.activeSessionRunning ?? null
    const activeTeamId = h.props.activeTeamId ?? null
    const activeProjectId = h.props.activeProjectId ?? null
    const teams = (h.props.teams ?? []).filter((t) => t.status !== "archived")
    const projects = (h.props.projects ?? []).filter((p) => !p.archived)
    const convResult = h.queries.conversations
    const nowMs = Date.now()

    const teamsById = new Map<string, string>(teams.map((t) => [t.id, t.name]))
    const projectsById = new Map<string, string>(projects.map((p) => [p.id, p.name]))
    const metaCtx: SessionMetaContext = {
      projectsById,
      teamsById,
      activeTeamName: activeTeamId ? (teamsById.get(activeTeamId) ?? null) : null
    }

    const teamResolved = h.props.teamContextResolved !== false
    const matchesActiveTeam = (convTeamId: string | undefined | null): boolean =>
      (convTeamId?.trim() || null) === activeTeamId
    const archivedIdSet = new Set(model.optimisticArchivedIds)
    const queriedConvs =
      teamResolved && AsyncResult.isSuccess(convResult)
        ? convResult.value.conversations.filter(
            (c) =>
              c.archived !== true &&
              !archivedIdSet.has(c.id) &&
              isNonEmptyConversation(c) &&
              c.isSideChat !== true &&
              matchesActiveTeam(c.teamId)
          )
        : []
    const activeSessionMatchesTeam =
      h.props.activeSessionTeamId === undefined
        ? true
        : matchesActiveTeam(h.props.activeSessionTeamId)
    const allConvs: Array<ConversationSummary> =
      teamResolved &&
      activeId.length > 0 &&
      activeSessionMatchesTeam &&
      h.props.activeSessionHasMessages === true &&
      h.props.activeConversationArchived !== true &&
      !archivedIdSet.has(activeId) &&
      !queriedConvs.some((c) => c.id === activeId)
        ? [
            {
              id: activeId,
              account: "",
              revision: 0,
              title: (h.props.activeSessionTitle ?? "").trim() || "New Session",
              sourceDevice: "web",
              workspace: "",
              pinned: false,
              archived: false,
              lastEventId: 1,
              running: activeRunning === true,
              createdAtMs: nowMs,
              updatedAtMs: nowMs,
              ...(activeTeamId !== null ? { teamId: activeTeamId } : {}),
              ...(activeProjectId !== null ? { projectId: activeProjectId } : {})
            },
            ...queriedConvs
          ]
        : queriedConvs

    const convConfirmed =
      AsyncResult.isSuccess(convResult) && convResult.value.confirmed !== false
    const isLoadingSessions =
      AsyncResult.isInitial(convResult) ||
      (allConvs.length === 0 && !AsyncResult.isFailure(convResult) && !convConfirmed)

    const resolveTitle = (conv: ConversationSummary): string =>
      model.optimisticTitles[conv.id] ?? formatTitle(conv)

    const needle = model.search.trim().toLowerCase()
    const filtered =
      needle.length === 0
        ? allConvs
        : allConvs.filter(
            (c) =>
              resolveTitle(c).toLowerCase().includes(needle) ||
              c.id.toLowerCase().includes(needle) ||
              c.workspace.toLowerCase().includes(needle) ||
              formatSessionContextLabel(c, metaCtx).toLowerCase().includes(needle)
          )

    const isConvActivelyRunning = (conv: ConversationSummary): boolean => {
      const isActive = conv.id === activeId
      const convRunning = isConversationRunning(conv)
      return isActive && activeRunning !== null ? activeRunning : convRunning
    }

    const showSearch =
      h.props.searchOpen === true || model.searchOpen || model.search.length > 0

    const projectNameById = new Map(projects.map((p) => [p.id, p.name] as const))
    const conversationThread = (conv: ConversationSummary): SidebarThread<SidebarMessage> => {
      const isActive = conv.id === activeId
      const title = resolveTitle(conv)
      const unread = !isActive && isThreadUnread(conv)
      const isRenaming = model.renamingId === conv.id
      const isSnoozed = conv.snoozedUntilMs !== undefined && conv.snoozedUntilMs > nowMs
      const isSettled = conv.settledAtMs !== undefined
      const shelf = conv.pinned
        ? ("pinned" as const)
        : isSettled
          ? ("settled" as const)
          : isSnoozed
            ? ("snoozed" as const)
            : ("working" as const)
      const environmentKind =
        conv.executionTarget === "desktop"
          ? ("local" as const)
          : conv.executionTarget === "cloud"
            ? ("cloud" as const)
            : undefined
      return {
        key: conv.id,
        title,
        state: isConvActivelyRunning(conv)
          ? "working"
          : conv.blockedQuestion !== undefined && conv.blockedQuestion.length > 0
            ? "waiting"
            : "idle",
        current: isActive,
        unread,
        shelf,
        timeAgo: formatSidebarRelativeAge(conv.updatedAtMs, nowMs),
        projectName: conv.projectId ? (projectNameById.get(conv.projectId) ?? null) : null,
        environment: environmentKind === "local" ? "Local" : environmentKind === "cloud" ? "Cloud" : null,
        ...(environmentKind !== undefined ? { environmentKind } : {}),
        branch: conv.branchName ?? null,
        parentId: conv.parentSessionId ?? null,
        onTogglePin: SidebarMessage.ClickedPin({ id: conv.id, title, pinned: conv.pinned }),
        testId: `sidebar-conv-${conv.id}`,
        onSelect: SidebarMessage.ClickedSelect({ id: conv.id }),
        menu: MoreMenu(h, {
          key: `sidebar-row-menu-${conv.id}`,
          label: `Actions for ${title}`,
          align: "end",
          testId: `sidebar-row-menu-${conv.id}`,
          items: [
            {
              value: "pin",
              label: conv.pinned ? "Unpin" : "Pin",
              icon: "pin",
              testId: `sidebar-pin-${conv.id}`
            },
            {
              value: "rename",
              label: "Rename",
              icon: "pencil",
              testId: `sidebar-rename-${conv.id}`
            },
            {
              value: "archive",
              label: "Archive",
              icon: "archive",
              testId: `sidebar-archive-${conv.id}`
            }
          ],
          onPick: (value) =>
            value === "pin"
              ? SidebarMessage.ClickedPin({ id: conv.id, title, pinned: conv.pinned })
              : value === "rename"
                ? SidebarMessage.StartedRename({ id: conv.id, title })
                : value === "archive"
                  ? SidebarMessage.ClickedArchive({ id: conv.id, title })
                  : undefined
        }),
        ...(isRenaming
          ? {
              below: h.div.class("oa-sidebar-rename-form").children(
                Input(h, {
                  value: model.renameDraft,
                  placeholder: "Chat title",
                  size: "xs",
                  variant: "outline",
                  ariaLabel: `Rename ${title}`,
                  testId: `sidebar-rename-input-${conv.id}`,
                  onInput: (value) => SidebarMessage.UpdatedRenameDraft({ value })
                }),
                Button(h, {
                  size: "xs",
                  variant: "soft",
                  color: "primary",
                  attrs: { "data-testid": `sidebar-rename-save-${conv.id}` },
                  onClick: SidebarMessage.SubmittedRename(),
                  children: ["Save"]
                }),
                Button(h, {
                  size: "xs",
                  variant: "ghost",
                  color: "secondary",
                  attrs: { "data-testid": `sidebar-rename-cancel-${conv.id}` },
                  onClick: SidebarMessage.CancelledRename(),
                  children: ["Cancel"]
                })
              )
            }
          : {})
      }
    }

    const visibleConvs = filterSidebarConversations(filtered, { activeId })
    const pinnedConvs = visibleConvs.filter((c) => c.pinned)
    const unpinnedConvs = visibleConvs.filter((c) => !c.pinned)

    const activeProjectIdSet = new Set(projects.map((p) => p.id))
    const expandedSet = new Set(model.expandedProjectIds)
    const folders: Array<SidebarProjectFolder<SidebarMessage>> = []
    for (const proj of projects) {
      const projConvs = unpinnedConvs.filter((c) => c.projectId === proj.id)
      const nameMatches = needle.length > 0 && proj.name.toLowerCase().includes(needle)
      if (needle.length > 0 && !nameMatches && projConvs.length === 0) {
        continue
      }
      const hasActiveConv = projConvs.some((c) => c.id === activeId)
      const defaultExpanded = projConvs.length > 0 || activeProjectId === proj.id
      const toggled = expandedSet.has(proj.id)
      const expanded =
        needle.length > 0 ||
        hasActiveConv ||
        (toggled ? !defaultExpanded : defaultExpanded)
      folders.push({
        id: proj.id,
        name: proj.name,
        expanded,
        active: activeProjectId === proj.id || hasActiveConv,
        threads: projConvs.map(conversationThread),
        onToggle: SidebarMessage.ToggledProjectFolder({ projectId: proj.id }),
        onNewChat: SidebarMessage.ClickedNewInProject({ projectId: proj.id }),
        testId: `sidebar-folder-${proj.id}`,
        newChatTestId: `sidebar-folder-new-${proj.id}`
      })
    }

    const ungroupedConvs = unpinnedConvs.filter(
      (c) => !(c.projectId && activeProjectIdSet.has(c.projectId))
    )
    const runningConvs = ungroupedConvs.filter(isConvActivelyRunning)
    const runningConvIds = new Set(runningConvs.map((c) => c.id))
    const recent = ungroupedConvs.filter((c) => !runningConvIds.has(c.id))
    const recentPart = partitionRecentChats(recent, {
      nowMs,
      olderRevealed: model.olderRevealed,
      activeId,
      bypassCutoff: needle.length > 0
    })
    const recentThreads = [...runningConvs, ...recentPart.visible].map(conversationThread)

    const creditsMicros =
      h.props.creditsMicros !== undefined && h.props.creditsMicros !== null
        ? Math.max(0, h.props.creditsMicros)
        : Math.max(0, h.props.usageSummary?.usdCreditsMicros ?? 0)
    const formattedCredits =
      h.props.signedIn === true && (h.props.creditsLoaded === true || h.props.usageSummary != null)
        ? formatUsdCredits(creditsMicros)
        : (h.props.creditsBadge ?? null)

    const displayName = h.props.userLabel || h.props.userEmail || "Account"
    const authReady =
      h.props.authChecked === true &&
      (h.props.workosEnabled === true || h.props.signedIn === true)

    const docsTeamId = activeTeamId ?? teams[0]?.id ?? null

    return KitSidebar(h, {
      label: "Threads",
      testId: "workspace-sidebar",
      landmark: true,
      onNew: SidebarMessage.ClickedNew(),
      newTestId: "sidebar-new-chat",
      searchToggle: {
        open: showSearch,
        onToggle: SidebarMessage.ToggledSearch(),
        label: "Search chats",
        testId: "sidebar-search-toggle"
      },
      ...(docsTeamId !== null
        ? {
            nav: [
              {
                key: "docs",
                label: "Docs",
                icon: "file-text" as const,
                current:
                  h.props.activeRouteTag === "TeamDocs" || h.props.activeRouteTag === "TeamDoc",
                onSelect: SidebarMessage.ClickedDocs({ teamId: docsTeamId }),
                testId: "sidebar-docs-nav"
              }
            ]
          }
        : {}),
      top: showSearch
        ? Input(h, {
            value: model.search,
            placeholder: "Search chats",
            size: "xs",
            variant: "outline",
            clearable: true,
            startAdornment: Icon(h, { name: "search", size: 14 }),
            ariaLabel: "Search chats",
            testId: "sidebar-search",
            onInput: (value) => SidebarMessage.UpdatedSearch({ value }),
            onClear: SidebarMessage.UpdatedSearch({ value: "" })
          })
        : undefined,
      pinnedThreads: pinnedConvs.map(conversationThread),
      folders,
      threads: recentThreads,
      loading: isLoadingSessions,
      emptyLabel: needle.length > 0 ? "No matches" : "No threads",
      ...(recentPart.remainingOlder > 0
        ? { more: { onSelect: SidebarMessage.ClickedLoadMoreOlder(), testId: "sidebar-load-more-btn" } }
        : {}),
      profile: !authReady
        ? null
        : h.props.signedIn
          ? SidebarAccountMenu(h, {
              key: "sidebar-account-menu",
              props: {
                userLabel: displayName,
                userEmail: h.props.userEmail ?? null,
                initials: getAccountInitials(displayName),
                creditsBadge: formattedCredits,
                creditsTestId: "sidebar-credits-amount",
                appVersion: h.props.appVersion ?? null,
                updateAvailable: false,
                ...(teams.length > 0
                  ? {
                      workspaces: teams.map((t) => ({ id: t.id, label: t.name })),
                      activeWorkspaceId: activeTeamId
                    }
                  : {}),
                testId: "sidebar-account-menu-trigger"
              },
              onEmit: {
                Picked: ({ action }) => SidebarMessage.PickedAccountMenuAction({ action }),
                PickedWorkspace: ({ workspaceId }) =>
                  SidebarMessage.PickedTeamContext({ value: workspaceId ?? PERSONAL_VALUE })
              }
            })
          : h.props.isDesktop
            ? SidebarProfileRow(h, {
                label: "Log in",
                onSelect: SidebarMessage.ClickedDesktopSignIn(),
                testId: "sidebar-signin-btn"
              })
            : SidebarProfileRow(h, { label: "Log in", href: "/login", testId: "sidebar-signin-btn" })
    })
  }
})
