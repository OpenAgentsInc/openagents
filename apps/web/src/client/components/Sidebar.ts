import { Command, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Effect, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import type { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import { isConversationRunning, isNonEmptyConversation } from "@openagentsinc/shared/turn-recovery.ts"
import {
  IntrospectListResponse,
  IntrospectSessionRecord
} from "@openagentsinc/shared/introspect.ts"
import { ProjectRecord, TeamSummary } from "@openagentsinc/shared/teams-projects.ts"
import {
  classifyThreadLifecycle,
  isThreadSettled,
  isThreadSnoozed,
  isThreadUnread,
  SNOOZE_PRESET_OPTIONS,
  ThreadUndoToastState,
  UNDO_TOAST_DURATION_MS,
  type SnoozePresetId
} from "@openagentsinc/shared/thread-hygiene.ts"
import { AppUpdateState } from "@openagentsinc/shared/app-update.ts"
import { UsageSummary } from "@openagentsinc/shared/usage.ts"
import {
  ENABLE_TEAMS_AND_PROJECTS_UI,
  isWebExtendedWorkspaceUiEnabled,
  OLDER_CHATS_PAGE_SIZE,
  partitionRecentChats
} from "@openagentsinc/shared/workspace-flags.ts"
import { BriefingsPanel } from "./BriefingsPanel.ts"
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
  SidebarTeamSwitcher,
  SidebarProfileRow,
  type SidebarThread,
  SidebarUpdateBanner
} from "@openagentsinc/ui/workbench"
import {
  CommandAck,
  UpdateConversationMetaCommand
} from "../commands/SessionCommands.ts"
import { BriefingsQuery } from "../queries/BriefingQueries.ts"
import { ConversationsStreamQuery } from "../queries/WorkspaceQueries.ts"

const FetchArchivedConversationsCmd = Command.make(
  "sidebar/FetchArchivedConversations",
  {
    args: {
      teamId: Schema.NullOr(Schema.String),
      projectId: Schema.NullOr(Schema.String)
    },
    mode: "switch"
  },
  ({ teamId, projectId }) =>
    Effect.promise(async () => {
      try {
        const qs = new URLSearchParams({ archived: "true", includeArchived: "1" })
        if (teamId) qs.set("teamId", teamId)
        if (projectId) qs.set("projectId", projectId)
        const res = await fetch(`/api/v1/conversations?${qs.toString()}`, {
          headers: { accept: "application/json" },
          credentials: "same-origin"
        })
        if (!res.ok) return SidebarMessage.LoadedArchived({ conversations: [] })
        const body = (await res.json()) as { readonly conversations?: ReadonlyArray<ConversationSummary> }
        const archived = (body.conversations ?? []).filter((c) => c.archived === true)
        return SidebarMessage.LoadedArchived({ conversations: archived })
      } catch {
        return SidebarMessage.LoadedArchived({ conversations: [] })
      }
    })
)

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

export const SidebarProps = Schema.Struct({
  activeSessionId: Schema.String,
  activeSessionRunning: Schema.optional(Schema.NullOr(Schema.Boolean)),
  activeSessionTitle: Schema.optional(Schema.String),
  activeSessionHasMessages: Schema.optional(Schema.Boolean),
  activeSessionTeamId: Schema.optional(Schema.NullOr(Schema.String)),
  activeConversationArchived: Schema.optional(Schema.Boolean),
  activeRouteTag: Schema.optional(Schema.String),
  refreshNonce: Schema.Number,
  activeTeamId: Schema.optional(Schema.NullOr(Schema.String)),
  teamContextResolved: Schema.optional(Schema.Boolean),
  activeProjectId: Schema.optional(Schema.NullOr(Schema.String)),
  teams: Schema.optional(Schema.Array(TeamSummary)),
  projects: Schema.optional(Schema.Array(ProjectRecord)),
  pendingInvitationCount: Schema.optional(Schema.Number),
  envCount: Schema.optional(Schema.Number),
  workosEnabled: Schema.optional(Schema.Boolean),
  authChecked: Schema.optional(Schema.Boolean),
  userLabel: Schema.optional(Schema.String),
  userEmail: Schema.optional(Schema.NullOr(Schema.String)),
  signedIn: Schema.optional(Schema.Boolean),
  theme: Schema.optional(Schema.Literals(["dark", "light"])),
  creditsBadge: Schema.optional(Schema.NullOr(Schema.String)),
  appVersion: Schema.optional(Schema.NullOr(Schema.String)),
  isDesktop: Schema.optional(Schema.Boolean),
  canPickLocalFolder: Schema.optional(Schema.Boolean),
  showProjects: Schema.optional(Schema.Boolean),
  showTeams: Schema.optional(Schema.Boolean),
  showEnvironments: Schema.optional(Schema.Boolean),
  extendedWorkspaceUi: Schema.optional(Schema.Boolean),
  localFolderLabel: Schema.optional(Schema.String),
  localBranch: Schema.optional(Schema.String),
  usageSummary: Schema.optional(Schema.NullOr(UsageSummary)),
  sessionContextPct: Schema.optional(Schema.Number),
  creditsMicros: Schema.optional(Schema.NullOr(Schema.Number)),
  creditsLoaded: Schema.optional(Schema.Boolean),
  creditsExpiresAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  introspect: Schema.optional(Schema.NullOr(IntrospectListResponse)),
  activeExternalSessionId: Schema.optional(Schema.NullOr(Schema.String)),
  webUpdate: Schema.optional(Schema.NullOr(AppUpdateState))
})
export type SidebarProps = typeof SidebarProps.Type

const ArchivedSummaryLite = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  workspace: Schema.String,
  sourceDevice: Schema.String,
  updatedAtMs: Schema.Number,
  archivedAtMs: Schema.optional(Schema.Number),
  teamId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String)
})

const SidebarShelfFilter = Schema.Literals([
  "active",
  "snoozed",
  "settled",
  "archived",
  "briefings"
])
type SidebarShelfFilter = typeof SidebarShelfFilter.Type

export const SidebarModel = Schema.Struct({
  search: Schema.String,
  searchOpen: Schema.Boolean,
  lifecycleFilter: SidebarShelfFilter,
  archivedLoading: Schema.Boolean,
  archivedItems: Schema.Array(ArchivedSummaryLite),
  optimisticRestoredIds: Schema.Array(Schema.String),
  optimisticArchivedIds: Schema.Array(Schema.String),
  openMenuConversationId: Schema.NullOr(Schema.String),
  customSnoozeInput: Schema.String,
  localRefresh: Schema.Number,
  workingCollapsed: Schema.Boolean,
  projectsCollapsed: Schema.Boolean,
  pinnedCollapsed: Schema.Boolean,
  sessionsCollapsed: Schema.Boolean,
  tuiCollapsed: Schema.Boolean,
  olderRevealed: Schema.Number,
  error: Schema.NullOr(Schema.String)
})
export type SidebarModel = typeof SidebarModel.Type

export const SidebarMessage = UiSchema.TaggedEnum({
  UpdatedSearch: { value: Schema.String },
  ToggledSearch: {},
  SelectedLifecycleFilter: { filter: Schema.String },
  LoadedArchived: { conversations: Schema.Array(Schema.Any) },
  ToggledRowMenu: { id: Schema.String },
  ClosedRowMenu: {},
  UpdatedCustomSnooze: { value: Schema.String },
  ClickedNew: {},
  ClickedSelect: { id: Schema.String, archived: Schema.optional(Schema.Boolean) },
  ClickedSelectExternal: { session: IntrospectSessionRecord },
  ClickedRefreshIntrospect: {},
  ClickedPin: { id: Schema.String, title: Schema.String, pinned: Schema.Boolean },
  ClickedSettle: {
    id: Schema.String,
    title: Schema.String,
    settled: Schema.Boolean,
    previousSettledAtMs: Schema.NullOr(Schema.Number)
  },
  ClickedToggleAutoSettleOptOut: {
    id: Schema.String,
    currentOptOut: Schema.Boolean
  },
  ClickedSnoozePreset: {
    id: Schema.String,
    title: Schema.String,
    preset: Schema.String,
    previousSnoozedUntilMs: Schema.NullOr(Schema.Number)
  },
  ClickedSnoozeCustom: {
    id: Schema.String,
    title: Schema.String,
    previousSnoozedUntilMs: Schema.NullOr(Schema.Number)
  },
  ClickedWake: {
    id: Schema.String,
    title: Schema.String,
    previousSnoozedUntilMs: Schema.NullOr(Schema.Number)
  },
  ClickedArchive: { id: Schema.String, title: Schema.String },
  ClickedRestore: { id: Schema.String, title: Schema.String },
  ClickedMarkReadToggle: { id: Schema.String, unread: Schema.Boolean },
  SettledMeta: { result: CommandAck },
  ClickedOpenPalette: {},
  ClickedHome: {},
  ClickedOpenTeams: {},
  ClickedOpenDocs: {},
  ClickedOpenEnvironments: {},
  ClickedOpenProjects: {},
  ClickedOpenInbox: {},
  ClickedPickFolder: {},
  ClickedDesktopSignIn: {},
  ClickedClose: {},
  PickedTeamContext: { value: Schema.String },
  ClickedSelectProject: { projectId: Schema.NullOr(Schema.String) },
  ToggledWorkingGroup: {},
  ToggledProjectsGroup: {},
  ToggledPinnedGroup: {},
  ToggledSessionsGroup: {},
  ToggledTuiGroup: {},
  ClickedLoadMoreOlder: {},
  PickedAccountMenuAction: { action: AccountMenuAction },
  ClickedOpenUsage: {},
  ClickedRefreshUsage: {},
  ClickedReloadForWebUpdate: {},
  RequestedTalkToBriefing: { prompt: Schema.String },
  RequestedFiveVersionsBriefing: { prompt: Schema.String },
  RefreshedBriefings: {}
})
export type SidebarMessage = typeof SidebarMessage.Type

export const SidebarEmit = UiSchema.TaggedEnum({
  SelectedConversation: { id: Schema.String, archived: Schema.optional(Schema.Boolean) },
  RequestedNewConversation: {},
  SelectedExternalSession: { session: IntrospectSessionRecord },
  SelectedTeam: { teamId: Schema.NullOr(Schema.String) },
  SelectedProject: { projectId: Schema.NullOr(Schema.String) },
  PerformedUndoableAction: { toast: ThreadUndoToastState },
  RequestedOpenPalette: {},
  RequestedOpenHome: {},
  RequestedOpenEnvironments: {},
  RequestedOpenTeams: {},
  RequestedOpenDocs: {},
  RequestedOpenProjects: {},
  RequestedOpenInbox: {},
  RequestedPickFolder: {},
  RequestedDesktopSignIn: {},
  RequestedOpenSettings: {},
  RequestedOpenCredits: {},
  RequestedRefreshUsage: {},
  RequestedReloadForWebUpdate: {},
  RequestedRefreshIntrospect: {},
  RequestedSignOut: {},
  RequestedTalkToBriefing: { prompt: Schema.String },
  RequestedFiveVersionsBriefing: { prompt: Schema.String },
  RequestedClose: {}
})
export type SidebarEmit = typeof SidebarEmit.Type

const PERSONAL_VALUE = "__personal__"

/** Short names for the snooze presets. */
const SNOOZE_SHORT_LABELS: Readonly<Record<string, string>> = {
  "1h": "1 hour",
  "3h": "3 hours",
  "tomorrow-9am": "Tomorrow",
  "next-monday": "Monday",
  indefinite: "Until woken"
}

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
  readonly previousSettledAtMs?: number | null | undefined
  readonly previousSnoozedUntilMs?: number | null | undefined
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
    ...(params.previousSettledAtMs !== undefined
      ? { previousSettledAtMs: params.previousSettledAtMs }
      : {}),
    ...(params.previousSnoozedUntilMs !== undefined
      ? { previousSnoozedUntilMs: params.previousSnoozedUntilMs }
      : {}),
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
              projectId: props.activeProjectId ?? null
            }
    },
    archivedConversations: {
      query: ConversationsStreamQuery,
      args: ({ props, model }) =>
        props.teamContextResolved === false
          ? undefined
          : {
              archived: true,
              refresh: props.refreshNonce + model.localRefresh,
              teamId: props.activeTeamId ?? null,
              projectId: props.activeProjectId ?? null
            }
    },
    briefings: {
      query: BriefingsQuery,
      args: ({ props, model }) => ({
        refresh: props.refreshNonce + model.localRefresh
      })
    }
  }
}).make({
  init: () => ({
    search: "",
    searchOpen: false,
    lifecycleFilter: "active" as SidebarShelfFilter,
    archivedLoading: false,
    archivedItems: [],
    optimisticRestoredIds: [],
    optimisticArchivedIds: [],
    openMenuConversationId: null,
    customSnoozeInput: "",
    localRefresh: 0,
    workingCollapsed: false,
    projectsCollapsed: false,
    pinnedCollapsed: false,
    sessionsCollapsed: false,
    tuiCollapsed: false,
    olderRevealed: 0,
    error: null
  }),
  update: {
    UpdatedSearch: ($, { value }) => $.evolve({ search: value }),
    ToggledSearch: ($) =>
      $.model.searchOpen
        ? $.evolve({ searchOpen: false, search: "" })
        : $.evolve({ searchOpen: true, sessionsCollapsed: false }),
    SelectedLifecycleFilter: ($, { filter }) => {
      const requested: SidebarShelfFilter =
        filter === "snoozed" ||
        filter === "settled" ||
        filter === "archived" ||
        filter === "briefings"
          ? filter
          : "active"
      const nextFilter: SidebarShelfFilter =
        requested !== "active" && $.model.lifecycleFilter === requested ? "active" : requested
      if (nextFilter === "archived") {
        return $.evolve({
          lifecycleFilter: nextFilter,
          archivedLoading: true,
          openMenuConversationId: null
        }).run(
          FetchArchivedConversationsCmd.make({
            teamId: $.props.activeTeamId ?? null,
            projectId: $.props.activeProjectId ?? null
          })
        )
      }
      return $.evolve({ lifecycleFilter: nextFilter, openMenuConversationId: null })
    },
    LoadedArchived: ($, { conversations }) => {
      const mapped = (conversations as ReadonlyArray<ConversationSummary>).map((c) => ({
        id: c.id,
        title: c.title,
        workspace: c.workspace,
        sourceDevice: c.sourceDevice,
        updatedAtMs: c.updatedAtMs,
        ...(c.archivedAtMs !== undefined ? { archivedAtMs: c.archivedAtMs } : {}),
        ...(c.teamId !== undefined ? { teamId: c.teamId } : {}),
        ...(c.projectId !== undefined ? { projectId: c.projectId } : {})
      }))
      return $.evolve({ archivedLoading: false, archivedItems: mapped })
    },
    ToggledRowMenu: ($, { id }) =>
      $.evolve({
        openMenuConversationId: $.model.openMenuConversationId === id ? null : id,
        customSnoozeInput: ""
      }),
    ClosedRowMenu: ($) => $.evolve({ openMenuConversationId: null }),
    UpdatedCustomSnooze: ($, { value }) => $.evolve({ customSnoozeInput: value }),
    ClickedNew: ($) => $.evolve({ error: null }).emit(SidebarEmit.RequestedNewConversation()),
    ClickedSelect: ($, { id, archived }) =>
      $.evolve({ openMenuConversationId: null })
        .emit(
          SidebarEmit.SelectedConversation({
            id,
            ...(archived !== undefined ? { archived } : {})
          })
        )
        .run(
          Command.map(
            RunThreadHygienePostCmd.make({
              url: `/api/sessions/${encodeURIComponent(id)}/read`,
              bodyJson: JSON.stringify({ unread: false })
            }),
            (result) => SidebarMessage.SettledMeta({ result })
          )
        ),
    ClickedSelectExternal: ($, { session }) =>
      $.emit(SidebarEmit.SelectedExternalSession({ session })),
    ClickedRefreshIntrospect: ($) => $.emit(SidebarEmit.RequestedRefreshIntrospect()),
    ClickedPin: ($, { id, title, pinned }) =>
      $.evolve({ error: null, openMenuConversationId: null })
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
    ClickedSettle: ($, { id, title, settled, previousSettledAtMs }) =>
      $.evolve({ error: null, openMenuConversationId: null })
        .emit(
          SidebarEmit.PerformedUndoableAction({
            toast: makeUndoToast({
              conversationId: id,
              title,
              action: settled ? "settle" : "unsettle",
              label: `${settled ? "Settled" : "Reopened"} "${title}"`,
              previousSettledAtMs
            })
          })
        )
        .run(
          Command.map(
            RunThreadHygienePostCmd.make({
              url: `/api/sessions/${encodeURIComponent(id)}/settle`,
              bodyJson: JSON.stringify({ settled })
            }),
            (result) => SidebarMessage.SettledMeta({ result })
          )
        ),
    ClickedToggleAutoSettleOptOut: ($, { id, currentOptOut }) =>
      $.evolve({ error: null, openMenuConversationId: null }).run(
        Command.map(
          UpdateConversationMetaCommand.make({ id, autoSettleOptOut: !currentOptOut }),
          (result) => SidebarMessage.SettledMeta({ result })
        )
      ),
    ClickedSnoozePreset: ($, { id, title, preset, previousSnoozedUntilMs }) =>
      $.evolve({ error: null, openMenuConversationId: null })
        .emit(
          SidebarEmit.PerformedUndoableAction({
            toast: makeUndoToast({
              conversationId: id,
              title,
              action: "snooze",
              label: `Snoozed "${title}"`,
              previousSnoozedUntilMs
            })
          })
        )
        .run(
          Command.map(
            RunThreadHygienePostCmd.make({
              url: `/api/sessions/${encodeURIComponent(id)}/snooze`,
              bodyJson: JSON.stringify({ preset })
            }),
            (result) => SidebarMessage.SettledMeta({ result })
          )
        ),
    ClickedSnoozeCustom: ($, { id, title, previousSnoozedUntilMs }) => {
      const raw = $.model.customSnoozeInput.trim()
      if (raw.length === 0) return $.model
      return $.evolve({ error: null, openMenuConversationId: null, customSnoozeInput: "" })
        .emit(
          SidebarEmit.PerformedUndoableAction({
            toast: makeUndoToast({
              conversationId: id,
              title,
              action: "snooze",
              label: `Snoozed "${title}"`,
              previousSnoozedUntilMs
            })
          })
        )
        .run(
          Command.map(
            RunThreadHygienePostCmd.make({
              url: `/api/sessions/${encodeURIComponent(id)}/snooze`,
              bodyJson: JSON.stringify({ untilIso: raw })
            }),
            (result) => SidebarMessage.SettledMeta({ result })
          )
        )
    },
    ClickedWake: ($, { id, title, previousSnoozedUntilMs }) =>
      $.evolve({ error: null, openMenuConversationId: null })
        .emit(
          SidebarEmit.PerformedUndoableAction({
            toast: makeUndoToast({
              conversationId: id,
              title,
              action: "wake",
              label: `Woke "${title}"`,
              previousSnoozedUntilMs
            })
          })
        )
        .run(
          Command.map(
            RunThreadHygienePostCmd.make({
              url: `/api/sessions/${encodeURIComponent(id)}/snooze`,
              bodyJson: JSON.stringify({ wake: true })
            }),
            (result) => SidebarMessage.SettledMeta({ result })
          )
        ),
    ClickedArchive: ($, { id, title }) =>
      $.evolve({
        error: null,
        openMenuConversationId: null,
        optimisticRestoredIds: $.model.optimisticRestoredIds.filter((itemId) => itemId !== id),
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
    ClickedRestore: ($, { id, title }) =>
      $.evolve({
        error: null,
        openMenuConversationId: null,
        archivedItems: $.model.archivedItems.filter((item) => item.id !== id),
        optimisticArchivedIds: $.model.optimisticArchivedIds.filter((itemId) => itemId !== id),
        optimisticRestoredIds: $.model.optimisticRestoredIds.includes(id)
          ? $.model.optimisticRestoredIds
          : [...$.model.optimisticRestoredIds, id]
      })
        .emit(
          SidebarEmit.PerformedUndoableAction({
            toast: makeUndoToast({
              conversationId: id,
              title,
              action: "unarchive",
              label: `Restored "${title}"`,
              previousArchived: true
            })
          })
        )
        .run(
          Command.map(
            UpdateConversationMetaCommand.make({ id, archived: false }),
            (result) => SidebarMessage.SettledMeta({ result })
          )
        ),
    ClickedMarkReadToggle: ($, { id, unread }) =>
      $.evolve({ error: null, openMenuConversationId: null }).run(
        Command.map(
          RunThreadHygienePostCmd.make({
            url: `/api/sessions/${encodeURIComponent(id)}/read`,
            bodyJson: JSON.stringify({ unread })
          }),
          (result) => SidebarMessage.SettledMeta({ result })
        )
      ),
    SettledMeta: ($, { result }) =>
      result._tag === "Ok"
        ? $.evolve({ localRefresh: $.model.localRefresh + 1, error: null })
        : $.evolve({ error: result.message, optimisticArchivedIds: [] }),
    ClickedOpenPalette: ($) => $.emit(SidebarEmit.RequestedOpenPalette()),
    ClickedHome: ($) => $.emit(SidebarEmit.RequestedOpenHome()),
    ClickedOpenTeams: ($) => $.emit(SidebarEmit.RequestedOpenTeams()),
    ClickedOpenDocs: ($) => $.emit(SidebarEmit.RequestedOpenDocs()),
    ClickedOpenEnvironments: ($) => $.emit(SidebarEmit.RequestedOpenEnvironments()),
    ClickedOpenProjects: ($) => $.emit(SidebarEmit.RequestedOpenProjects()),
    ClickedOpenInbox: ($) => $.emit(SidebarEmit.RequestedOpenInbox()),
    ClickedPickFolder: ($) => $.emit(SidebarEmit.RequestedPickFolder()),
    ClickedDesktopSignIn: ($) => $.emit(SidebarEmit.RequestedDesktopSignIn()),
    ClickedClose: ($) => $.emit(SidebarEmit.RequestedClose()),
    PickedTeamContext: ($, { value }) =>
      $.emit(
        SidebarEmit.SelectedTeam({
          teamId: value === PERSONAL_VALUE ? null : value
        })
      ),
    ClickedSelectProject: ($, { projectId }) =>
      $.emit(SidebarEmit.SelectedProject({ projectId })),
    ToggledWorkingGroup: ($) => $.evolve({ workingCollapsed: !$.model.workingCollapsed }),
    ToggledProjectsGroup: ($) => $.evolve({ projectsCollapsed: !$.model.projectsCollapsed }),
    ToggledPinnedGroup: ($) => $.evolve({ pinnedCollapsed: !$.model.pinnedCollapsed }),
    ToggledSessionsGroup: ($) => $.evolve({ sessionsCollapsed: !$.model.sessionsCollapsed }),
    ToggledTuiGroup: ($) => $.evolve({ tuiCollapsed: !$.model.tuiCollapsed }),
    ClickedLoadMoreOlder: ($) =>
      $.evolve({ olderRevealed: $.model.olderRevealed + OLDER_CHATS_PAGE_SIZE }),
    PickedAccountMenuAction: ($, { action }) => {
      switch (action) {
        case "settings":
          return $.emit(SidebarEmit.RequestedOpenSettings())
        case "credits":
          return $.emit(SidebarEmit.RequestedOpenCredits())
        case "environments":
          return $.emit(SidebarEmit.RequestedOpenEnvironments())
        case "teams":
          return $.emit(SidebarEmit.RequestedOpenTeams())
        case "sign-out":
          return $.emit(SidebarEmit.RequestedSignOut())
        case "sign-in":
          return $.model
      }
    },
    ClickedOpenUsage: ($) => $.emit(SidebarEmit.RequestedOpenCredits()),
    ClickedRefreshUsage: ($) => $.emit(SidebarEmit.RequestedRefreshUsage()),
    ClickedReloadForWebUpdate: ($) => $.emit(SidebarEmit.RequestedReloadForWebUpdate()),
    RequestedTalkToBriefing: ($, { prompt }) =>
      $.emit(SidebarEmit.RequestedTalkToBriefing({ prompt })),
    RequestedFiveVersionsBriefing: ($, { prompt }) =>
      $.emit(SidebarEmit.RequestedFiveVersionsBriefing({ prompt })),
    RefreshedBriefings: ($) => $.evolve({ localRefresh: $.model.localRefresh + 1 })
  },
  view: (h, model) => {
    const extendedUi = h.props.extendedWorkspaceUi ?? isWebExtendedWorkspaceUiEnabled()
    const teamsProjectsUi = ENABLE_TEAMS_AND_PROJECTS_UI || extendedUi
    const activeId = h.props.activeSessionId
    const activeRunning = h.props.activeSessionRunning ?? null
    const activeTeamId = h.props.activeTeamId ?? null
    const activeProjectId = h.props.activeProjectId ?? null
    const teams = h.props.teams ?? []
    const projects = h.props.projects ?? []
    const convResult = h.queries.conversations
    const archivedResult = h.queries.archivedConversations
    const briefingsResult = h.queries.briefings
    const briefingsData = AsyncResult.isSuccess(briefingsResult) ? briefingsResult.value : null
    const briefingsItems = briefingsData ? [...briefingsData.items] : []
    const briefingsLoading =
      AsyncResult.isInitial(briefingsResult) ||
      (briefingsItems.length === 0 && AsyncResult.isWaiting(briefingsResult))
    const briefingsUnreadCount = briefingsData
      ? briefingsData.unreadCount
      : briefingsItems.filter((item) => item.status === "unread").length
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
      (allConvs.length === 0 &&
        !AsyncResult.isFailure(convResult) &&
        (!convConfirmed || AsyncResult.isWaiting(convResult)))

    const restoredIdSet = new Set(model.optimisticRestoredIds)
    const archivedById = new Map<
      string,
      {
        readonly id: string
        readonly title: string
        readonly workspace: string
        readonly sourceDevice: string
        readonly updatedAtMs: number
        readonly archivedAtMs?: number | undefined
        readonly teamId?: string | undefined
        readonly projectId?: string | undefined
      }
    >()
    if (AsyncResult.isSuccess(archivedResult)) {
      for (const c of archivedResult.value.conversations) {
        if (
          c.archived !== true ||
          !isNonEmptyConversation(c) ||
          c.isSideChat === true ||
          !matchesActiveTeam(c.teamId)
        ) {
          continue
        }
        if (restoredIdSet.has(c.id)) continue
        archivedById.set(c.id, {
          id: c.id,
          title: c.title,
          workspace: c.workspace,
          sourceDevice: c.sourceDevice,
          updatedAtMs: c.updatedAtMs,
          ...(c.archivedAtMs !== undefined ? { archivedAtMs: c.archivedAtMs } : {}),
          ...(c.teamId !== undefined ? { teamId: c.teamId } : {}),
          ...(c.projectId !== undefined ? { projectId: c.projectId } : {})
        })
      }
    }
    for (const item of model.archivedItems) {
      if (restoredIdSet.has(item.id) || archivedById.has(item.id)) continue
      archivedById.set(item.id, item)
    }
    const mergedArchivedItems = Array.from(archivedById.values()).sort(
      (a, b) => (b.archivedAtMs ?? b.updatedAtMs) - (a.archivedAtMs ?? a.updatedAtMs)
    )
    const isArchivedLoading =
      mergedArchivedItems.length === 0 &&
      (model.archivedLoading || AsyncResult.isInitial(archivedResult))

    const activeCount = allConvs.filter((c) => classifyThreadLifecycle(c, nowMs) === "active").length
    const snoozedCount = allConvs.filter((c) => classifyThreadLifecycle(c, nowMs) === "snoozed").length
    const settledCount = allConvs.filter((c) => classifyThreadLifecycle(c, nowMs) === "settled").length
    const archivedCount = mergedArchivedItems.length

    const lifecycleFiltered =
      model.lifecycleFilter === "archived" || model.lifecycleFilter === "briefings"
        ? []
        : allConvs.filter((c) => classifyThreadLifecycle(c, nowMs) === model.lifecycleFilter)

    const needle = model.search.trim().toLowerCase()
    const filtered =
      needle.length === 0
        ? lifecycleFiltered
        : lifecycleFiltered.filter(
            (c) =>
              formatTitle(c).toLowerCase().includes(needle) ||
              c.id.toLowerCase().includes(needle) ||
              c.workspace.toLowerCase().includes(needle) ||
              formatSessionContextLabel(c, metaCtx).toLowerCase().includes(needle)
          )

    const isConvActivelyRunning = (conv: ConversationSummary): boolean => {
      const isActive = conv.id === activeId
      const convRunning = isConversationRunning(conv)
      return isActive && activeRunning !== null ? activeRunning : convRunning
    }

    const runningConvs =
      model.lifecycleFilter === "active" ? filtered.filter(isConvActivelyRunning) : []
    const runningConvIds = new Set(runningConvs.map((c) => c.id))
    const recent = filtered.filter((c) => !c.pinned && !runningConvIds.has(c.id))
    const showSearch = model.searchOpen || model.search.length > 0

    const introspect = h.props.introspect ?? null
    const activeExternalId = h.props.activeExternalSessionId ?? null
    const rawIntrospectSessions = introspect?.sessions ?? []

    const matchesIntrospect = (s: IntrospectSessionRecord): boolean =>
      needle.length === 0 ||
      s.title.toLowerCase().includes(needle) ||
      s.harness.toLowerCase().includes(needle) ||
      s.machineLabel.toLowerCase().includes(needle) ||
      s.cwd.toLowerCase().includes(needle) ||
      s.id.toLowerCase().includes(needle)

    const tuiSessions = rawIntrospectSessions.filter(
      (s) => s.kind === "tui" && matchesIntrospect(s)
    )

    const runningExternal = rawIntrospectSessions.filter(
      (s) => s.kind === "tui" && s.status === "running" && matchesIntrospect(s)
    )
    const workingCount = runningConvs.length + runningExternal.length

    const creditsMicros =
      h.props.creditsMicros !== undefined && h.props.creditsMicros !== null
        ? Math.max(0, h.props.creditsMicros)
        : Math.max(0, h.props.usageSummary?.usdCreditsMicros ?? 0)
    const externalThread = (s: IntrospectSessionRecord): SidebarThread<SidebarMessage> => ({
      key: `tui-${s.id}`,
      title: s.title || s.id,
      state: s.status === "running" ? "working" : "idle",
      current: activeExternalId === s.id,
      testId: `sidebar-tui-${s.id}`,
      onSelect: SidebarMessage.ClickedSelectExternal({ session: s })
    })

    const renderSnoozePanel = (conv: ConversationSummary, title: string, snoozed: boolean, unread: boolean) =>
      h.div
        .class("oa-sidebar-thread-panel")
        .attrs({
          role: "group",
          "aria-label": `Snooze ${title}`,
          "data-testid": `sidebar-thread-menu-${conv.id}`
        })
        .children(
          h.div.class("flex flex-wrap gap-1").children(
            snoozed
              ? Button(h, {
                  color: "secondary",
                  variant: "outline",
                  size: "2xs",
                  attrs: { "data-testid": `sidebar-wake-${conv.id}` },
                  onClick: SidebarMessage.ClickedWake({
                    id: conv.id,
                    title,
                    previousSnoozedUntilMs: conv.snoozedUntilMs ?? null
                  }),
                  children: "Wake now"
                })
              : null,
            ...SNOOZE_PRESET_OPTIONS.map((preset) =>
              Button(h, {
                key: preset.id,
                color: "secondary",
                variant: "ghost",
                size: "2xs",
                attrs: { "data-testid": `sidebar-snooze-${conv.id}-${preset.id}` },
                onClick: SidebarMessage.ClickedSnoozePreset({
                  id: conv.id,
                  title,
                  preset: preset.id as SnoozePresetId,
                  previousSnoozedUntilMs: conv.snoozedUntilMs ?? null
                }),
                children: SNOOZE_SHORT_LABELS[preset.id] ?? preset.label
              })
            )
          ),
          h.div.class("flex items-center gap-1").children(
            Input(h, {
              value: model.customSnoozeInput,
              placeholder: "2026-12-01T09:00",
              size: "xs",
              variant: "outline",
              ariaLabel: "Snooze until",
              testId: `sidebar-snooze-custom-input-${conv.id}`,
              onInput: (value) => SidebarMessage.UpdatedCustomSnooze({ value })
            }),
            Button(h, {
              color: "secondary",
              variant: "outline",
              size: "2xs",
              attrs: { "data-testid": `sidebar-snooze-custom-apply-${conv.id}` },
              onClick: SidebarMessage.ClickedSnoozeCustom({
                id: conv.id,
                title,
                previousSnoozedUntilMs: conv.snoozedUntilMs ?? null
              }),
              children: "Snooze"
            })
          ),
          h.div.class("flex flex-wrap items-center justify-between gap-1").children(
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              attrs: { "data-testid": `sidebar-unread-toggle-${conv.id}` },
              onClick: SidebarMessage.ClickedMarkReadToggle({ id: conv.id, unread: !unread }),
              children: unread ? "Mark read" : "Mark unread"
            }),
            Button(h, {
              color: "secondary",
              variant: "ghost",
              size: "2xs",
              attrs: { "data-testid": `sidebar-autosettle-optout-${conv.id}` },
              onClick: SidebarMessage.ClickedToggleAutoSettleOptOut({
                id: conv.id,
                currentOptOut: conv.autoSettleOptOut === true
              }),
              children: conv.autoSettleOptOut === true ? "Allow auto-settle" : "Keep open"
            })
          )
        )

    const conversationThread = (conv: ConversationSummary): SidebarThread<SidebarMessage> => {
      const isActive = conv.id === activeId && activeExternalId === null
      const title = formatTitle(conv)
      const snoozed = isThreadSnoozed(conv, nowMs)
      const settled = isThreadSettled(conv)
      const unread = !isActive && isThreadUnread(conv)
      const panelOpen = extendedUi && model.openMenuConversationId === conv.id
      return {
        key: conv.id,
        title,
        state: isConvActivelyRunning(conv) ? "working" : "idle",
        current: isActive,
        quiet: settled || snoozed,
        unread,
        testId: `sidebar-conv-${conv.id}`,
        onSelect: SidebarMessage.ClickedSelect({ id: conv.id }),
        menu: MoreMenu(h, {
          key: `sidebar-row-menu-${conv.id}`,
          label: "Thread actions",
          align: "end",
          testId: `sidebar-row-menu-${conv.id}`,
          items: [
            {
              value: "pin",
              label: conv.pinned ? "Unpin" : "Pin",
              icon: "pin",
              testId: `sidebar-pin-${conv.id}`
            },
            ...(extendedUi
              ? [
                  {
                    value: "settle",
                    label: settled ? "Reopen" : "Settle",
                    icon: settled ? ("rotate-ccw" as const) : ("check-circle" as const),
                    testId: `sidebar-settle-${conv.id}`
                  },
                  {
                    value: "snooze",
                    label: "Snooze",
                    icon: "clock" as const,
                    ...(panelOpen ? { checked: true } : {}),
                    testId: `sidebar-menu-btn-${conv.id}`
                  }
                ]
              : []),
            { value: "archive", label: "Archive", icon: "archive", testId: `sidebar-archive-${conv.id}` }
          ],
          onPick: (value) =>
            value === "pin"
              ? SidebarMessage.ClickedPin({ id: conv.id, title, pinned: conv.pinned })
              : value === "settle"
                ? SidebarMessage.ClickedSettle({
                    id: conv.id,
                    title,
                    settled: !settled,
                    previousSettledAtMs: conv.settledAtMs ?? null
                  })
                : value === "snooze"
                  ? SidebarMessage.ToggledRowMenu({ id: conv.id })
                  : value === "archive"
                    ? SidebarMessage.ClickedArchive({ id: conv.id, title })
                    : undefined
        }),
        ...(panelOpen ? { below: renderSnoozePanel(conv, title, snoozed, unread) } : {})
      }
    }

    const filteredArchived =
      needle.length === 0
        ? mergedArchivedItems
        : mergedArchivedItems.filter(
            (c) =>
              formatTitle(c).toLowerCase().includes(needle) ||
              c.id.toLowerCase().includes(needle) ||
              c.workspace.toLowerCase().includes(needle)
          )

    const recentPart = partitionRecentChats(recent, {
      nowMs,
      olderRevealed: model.olderRevealed,
      activeId,
      bypassCutoff: needle.length > 0 || model.lifecycleFilter !== "active"
    })
    // Pinned threads first, then the rest by recency. A working thread keeps its place.
    const orderedConvs = [
      ...filtered.filter((c) => c.pinned),
      ...filtered.filter((c) => !c.pinned && runningConvIds.has(c.id)),
      ...recentPart.visible
    ]
    const externalSessions =
      model.lifecycleFilter !== "active" ? [] : extendedUi ? tuiSessions : runningExternal

    const threads: ReadonlyArray<SidebarThread<SidebarMessage>> =
      model.lifecycleFilter === "archived"
        ? filteredArchived.map((item) => {
            const title = formatTitle(item)
            return {
              key: `archived-${item.id}`,
              title,
              quiet: true,
              current: item.id === activeId,
              testId: `sidebar-archived-${item.id}`,
              onSelect: SidebarMessage.ClickedSelect({ id: item.id, archived: true }),
              menu: MoreMenu(h, {
                key: `sidebar-row-menu-${item.id}`,
                label: "Thread actions",
                align: "end",
                testId: `sidebar-row-menu-${item.id}`,
                items: [
                  {
                    value: "restore",
                    label: "Restore",
                    icon: "rotate-ccw",
                    testId: `sidebar-restore-${item.id}`
                  }
                ],
                onPick: () => SidebarMessage.ClickedRestore({ id: item.id, title })
              })
            }
          })
        : [...orderedConvs.map(conversationThread), ...externalSessions.map(externalThread)]

    const lifecycleItem = (
      value: SidebarShelfFilter,
      label: string,
      icon: "inbox" | "clock" | "check-circle" | "archive" | "radio",
      count: number,
      separatorBefore = false
    ) => ({
      value: `filter:${value}`,
      label,
      icon,
      ...(count > 0 ? { detail: String(count) } : {}),
      ...(model.lifecycleFilter === value ? { checked: true } : {}),
      ...(separatorBefore ? { separatorBefore: true } : {}),
      testId: `sidebar-filter-${value}`
    })

    const showProjectsNav = teamsProjectsUi && h.props.showProjects !== false
    const showDocsNav = teamsProjectsUi && teamResolved && activeTeamId !== null
    const displayName = h.props.userLabel || h.props.userEmail || "Account"
    const authReady = h.props.workosEnabled === true && h.props.authChecked === true

    return KitSidebar(h, {
      label: "Threads",
      testId: "workspace-sidebar",
      landmark: true,
      onNew: SidebarMessage.ClickedNew(),
      newTestId: "sidebar-new-chat",
      ...(authReady && h.props.signedIn === true && teamsProjectsUi
        ? {
            team: SidebarTeamSwitcher(h, {
              key: "sidebar-team-menu",
              teams: teams.filter((t) => t.status !== "archived").map((t) => ({ id: t.id, label: t.name })),
              activeTeamId,
              loading: !teamResolved,
              onPickTeam: (teamId) => SidebarMessage.PickedTeamContext({ value: teamId ?? PERSONAL_VALUE }),
              onAction: (action) => SidebarMessage.PickedAccountMenuAction({ action }),
              testId: "sidebar-team-menu"
            })
          }
        : {}),
      menu: MoreMenu(h, {
        key: "sidebar-menu",
        label: "Sidebar actions",
        size: "md",
        align: "end",
        testId: "sidebar-menu",
        items: [
          { value: "home", label: "Home", icon: "openagents", testId: "rail-home-btn" },
          { value: "search", label: "Search", icon: "search", detail: "⌘K", testId: "sidebar-palette-btn" },
          {
            value: "filter",
            label: "Filter",
            icon: "filter",
            ...(showSearch ? { checked: true } : {}),
            testId: "sidebar-filter-toggle"
          },
          ...((h.props.canPickLocalFolder ?? h.props.isDesktop)
            ? [
                {
                  value: "folder",
                  label: "Choose folder",
                  icon: "folder" as const,
                  ...(h.props.localFolderLabel ? { detail: h.props.localFolderLabel } : {}),
                  testId: "sidebar-pick-folder-btn"
                }
              ]
            : []),
          ...(extendedUi || workingCount > 0
            ? [{ value: "refresh", label: "Refresh", icon: "refresh" as const, testId: "sidebar-working-refresh-btn" }]
            : []),
          ...(extendedUi
            ? [
                lifecycleItem("active", "Active", "inbox", activeCount, true),
                lifecycleItem("snoozed", "Snoozed", "clock", snoozedCount),
                lifecycleItem("settled", "Settled", "check-circle", settledCount),
                lifecycleItem("archived", "Archive", "archive", archivedCount),
                lifecycleItem("briefings", "Briefings", "radio", briefingsUnreadCount)
              ]
            : [])
        ],
        onPick: (value) =>
          value === "home"
            ? SidebarMessage.ClickedHome()
            : value === "search"
            ? SidebarMessage.ClickedOpenPalette()
            : value === "filter"
              ? SidebarMessage.ToggledSearch()
              : value === "folder"
                ? SidebarMessage.ClickedPickFolder()
                : value === "refresh"
                  ? SidebarMessage.ClickedRefreshIntrospect()
                  : value.startsWith("filter:")
                    ? SidebarMessage.SelectedLifecycleFilter({ filter: value.slice("filter:".length) })
                    : undefined
      }),
      nav: [
        ...(showProjectsNav
          ? [
              {
                key: "projects",
                label: "Projects",
                icon: "layers" as const,
                current:
                  h.props.activeRouteTag === "Projects" ||
                  h.props.activeRouteTag === "ProjectWorkspace",
                testId: "sidebar-projects-btn",
                onSelect: SidebarMessage.ClickedOpenProjects(),
                // Picking a project scopes the thread list and new chats to it.
                ...(projects.length > 0
                  ? {
                      menu: MoreMenu(h, {
                        key: "sidebar-projects-menu",
                        label: "Pick project",
                        align: "end",
                        testId: "sidebar-projects-menu",
                        items: projects.map((proj) => ({
                          value: proj.id,
                          label: proj.name,
                          ...(activeProjectId === proj.id ? { checked: true } : {}),
                          testId: `sidebar-project-${proj.id}`
                        })),
                        onPick: (projectId) => SidebarMessage.ClickedSelectProject({ projectId })
                      })
                    }
                  : {})
              },
              {
                key: "inbox",
                label: "Inbox",
                icon: "inbox" as const,
                current: h.props.activeRouteTag === "Inbox",
                testId: "sidebar-inbox-btn",
                onSelect: SidebarMessage.ClickedOpenInbox()
              }
            ]
          : []),
        ...(showDocsNav
          ? [
              {
                key: "docs",
                label: "Docs",
                icon: "file-text" as const,
                current:
                  h.props.activeRouteTag === "TeamDocs" ||
                  h.props.activeRouteTag === "TeamDoc",
                testId: "sidebar-docs-btn",
                onSelect: SidebarMessage.ClickedOpenDocs()
              }
            ]
          : [])
      ],
      top: showSearch
        ? Input(h, {
            value: model.search,
            placeholder: "Filter",
            size: "xs",
            variant: "outline",
            clearable: true,
            startAdornment: Icon(h, { name: "filter", size: 14 }),
            ariaLabel: "Filter threads",
            testId: "sidebar-search",
            onInput: (value) => SidebarMessage.UpdatedSearch({ value }),
            onClear: SidebarMessage.UpdatedSearch({ value: "" })
          })
        : undefined,
      threads,
      loading:
        model.lifecycleFilter === "archived"
          ? isArchivedLoading
          : model.lifecycleFilter !== "briefings" && isLoadingSessions,
      emptyLabel: needle.length > 0 ? "No matches" : "No threads",
      ...(model.lifecycleFilter === "briefings"
        ? {
            body: BriefingsPanel(h, {
              key: "sidebar-briefings-panel",
              props: {
                items: briefingsItems,
                loading: briefingsLoading,
                sourceCount: briefingsData?.sources.length ?? 0
              },
              onEmit: {
                RequestedTalkToItem: ({ prompt }) =>
                  SidebarMessage.RequestedTalkToBriefing({ prompt }),
                RequestedFiveVersions: ({ prompt }) =>
                  SidebarMessage.RequestedFiveVersionsBriefing({ prompt }),
                SavedToLibrary: () => SidebarMessage.RefreshedBriefings(),
                MutedTopic: () => SidebarMessage.RefreshedBriefings(),
                RefreshedBriefings: () => SidebarMessage.RefreshedBriefings()
              }
            })
          }
        : {}),
      ...(model.lifecycleFilter !== "archived" &&
      model.lifecycleFilter !== "briefings" &&
      recentPart.remainingOlder > 0
        ? { more: { onSelect: SidebarMessage.ClickedLoadMoreOlder(), testId: "sidebar-load-more-btn" } }
        : {}),
      notice:
        h.props.webUpdate?.status === "available"
          ? SidebarUpdateBanner(h, {
              status: h.props.webUpdate.status,
              channel: h.props.webUpdate.channel,
              latestVersion: h.props.webUpdate.latestVersion,
              latestCommit: h.props.webUpdate.latestCommit,
              autoApplyMode: "reload",
              variant: "sidebar",
              testId: "web-update-banner",
              actionTestId: "web-update-reload",
              onApply: SidebarMessage.ClickedReloadForWebUpdate()
            })
          : undefined,
      profile: !authReady
        ? null
        : h.props.signedIn
          ? SidebarAccountMenu(h, {
              key: "sidebar-account-menu",
              props: {
                userLabel: displayName,
                userEmail: h.props.userEmail ?? null,
                initials: getAccountInitials(displayName),
                appVersion: h.props.appVersion ?? null,
                showTeams: teamsProjectsUi,
                ...(h.props.envCount !== undefined ? { envCount: h.props.envCount } : {}),
                ...(teamsProjectsUi
                  ? {
                      workspaces: teams
                        .filter((t) => t.status !== "archived")
                        .map((t) => ({ id: t.id, label: t.name }))
                    }
                  : {}),
                activeWorkspaceId: activeTeamId,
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
            : SidebarProfileRow(h, { label: "Log in", href: "/login", testId: "sidebar-signin-btn" }),
      settings: {
        onSelect: SidebarMessage.PickedAccountMenuAction({ action: "settings" }),
        current: h.props.activeRouteTag === "Settings",
        testId: "sidebar-settings"
      },
      ...(h.props.signedIn === true && (h.props.creditsLoaded === true || h.props.usageSummary != null)
        ? {
            credits: {
              amount: formatUsdCredits(creditsMicros),
              onSelect: SidebarMessage.ClickedOpenUsage(),
              testId: "sidebar-credits",
              amountTestId: "sidebar-credits-amount"
            }
          }
        : {})
    })
  }
})
