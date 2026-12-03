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
  formatSnoozeUntilLabel,
  isThreadSettled,
  isThreadSnoozed,
  isThreadUnread,
  SNOOZE_PRESET_OPTIONS,
  ThreadUndoToastState,
  UNDO_TOAST_DURATION_MS,
  type SnoozePresetId
} from "@openagentsinc/shared/thread-hygiene.ts"
import { UsageSummary } from "@openagentsinc/shared/usage.ts"
import {
  ENABLE_TEAMS_AND_PROJECTS_UI,
  ENABLE_WEB_EXTENDED_WORKSPACE_UI,
  OLDER_CHATS_PAGE_SIZE,
  partitionRecentChats
} from "@openagentsinc/shared/workspace-flags.ts"
import { BriefingsPanel } from "./BriefingsPanel.ts"
import { UsageStrip } from "@openagentsinc/ui/ai"
import { Icon } from "@openagentsinc/ui/icons"
import { Badge, Button, EmptyMessage, Input, LoadingIndicator, Select } from "@openagentsinc/ui/primitives"
import { AccountMenuAction, SidebarAccountMenu, SidebarFooterRow, SidebarGroup, SidebarIconButton, SidebarLifecycleShelf, SidebarPrimaryAction, SidebarSessionRow } from "@openagentsinc/ui/workbench"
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
  activeRouteTag: Schema.optional(Schema.String),
  refreshNonce: Schema.Number,
  activeTeamId: Schema.optional(Schema.NullOr(Schema.String)),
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
  extendedWorkspaceUi: Schema.optional(Schema.Boolean),
  localFolderLabel: Schema.optional(Schema.String),
  localBranch: Schema.optional(Schema.String),
  usageSummary: Schema.optional(Schema.NullOr(UsageSummary)),
  sessionContextPct: Schema.optional(Schema.Number),
  creditsMicros: Schema.optional(Schema.NullOr(Schema.Number)),
  creditsExpiresAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  starterClaimed: Schema.optional(Schema.Boolean),
  starterCapReached: Schema.optional(Schema.Boolean),
  introspect: Schema.optional(Schema.NullOr(IntrospectListResponse)),
  activeExternalSessionId: Schema.optional(Schema.NullOr(Schema.String))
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
  ClickedOpenTeams: {},
  ClickedOpenProjects: {},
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
  ClickedOpenClaimCredits: {},
  ClickedRefreshUsage: {},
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
  RequestedOpenEnvironments: {},
  RequestedOpenTeams: {},
  RequestedOpenProjects: {},
  RequestedPickFolder: {},
  RequestedDesktopSignIn: {},
  RequestedOpenSettings: {},
  RequestedOpenCredits: {},
  RequestedOpenClaimCredits: {},
  RequestedRefreshUsage: {},
  RequestedRefreshIntrospect: {},
  RequestedToggleTheme: {},
  RequestedSignOut: {},
  RequestedTalkToBriefing: { prompt: Schema.String },
  RequestedFiveVersionsBriefing: { prompt: Schema.String },
  RequestedClose: {}
})
export type SidebarEmit = typeof SidebarEmit.Type

const PERSONAL_VALUE = "__personal__"

const formatTitle = (conv: { readonly id: string; readonly title: string }): string => {
  if (conv.title.trim().length > 0) return conv.title.trim()
  if (conv.id === "demo") return "Default Workspace"
  return "New chat"
}

const getInitials = (who: string): string => {
  const cleaned = who.trim()
  if (cleaned.length === 0) return "OA"
  const parts = cleaned.split(/[\s@._-]+/).filter((p) => p.length > 0)
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase()
  }
  return cleaned.slice(0, 2).toUpperCase()
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const OPAQUE_SESSION_ID_RE = /^(?:cnv|conv|ses|sess|trn|s)[_-][a-z0-9_-]{6,}$/i
const HEX_HASH_RE = /^[0-9a-f]{16,}$/i

const isOpaqueWorkspaceSegment = (segment: string, convId: string): boolean => {
  const trimmed = segment.trim()
  if (trimmed.length === 0) return true
  if (trimmed === convId) return true
  const lower = trimmed.toLowerCase()
  if (lower === "workspace" || lower === "tmp" || lower === "cloud") return true
  if (UUID_RE.test(trimmed)) return true
  if (OPAQUE_SESSION_ID_RE.test(trimmed)) return true
  if (HEX_HASH_RE.test(trimmed)) return true
  return false
}

const meaningfulWorkspaceName = (workspace: string, convId: string): string => {
  const cleaned = workspace.trim().replace(/\/+$/, "")
  if (cleaned.length === 0) return ""
  const parts = cleaned.split("/").filter((part) => part.length > 0)
  const leaf = parts[parts.length - 1] ?? ""
  return isOpaqueWorkspaceSegment(leaf, convId) ? "" : leaf
}

const shortRepoLabel = (repo: string): string => {
  const cleaned = repo.trim()
  if (cleaned.length === 0) return ""
  const idx = cleaned.indexOf("/")
  return idx >= 0 ? cleaned.slice(idx + 1) : cleaned
}

const formatRelativeAge = (updatedAtMs: number): string => {
  if (updatedAtMs < 1_700_000_000_000) return ""
  const minuteBucketNow = Math.floor(Date.now() / 60_000) * 60_000
  const diffMs = Math.max(0, minuteBucketNow - updatedAtMs)
  const mins = Math.floor(diffMs / 60_000)
  if (mins < 1) return "now"
  if (mins < 60) return `${mins}m`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h`
  const days = Math.floor(hours / 24)
  if (days < 30) return `${days}d`
  const months = Math.floor(days / 30)
  return `${months}mo`
}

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
      args: ({ props, model }) => ({
        archived: false,
        refresh: props.refreshNonce + model.localRefresh,
        teamId: props.activeTeamId ?? null,
        projectId: props.activeProjectId ?? null
      })
    },
    archivedConversations: {
      query: ConversationsStreamQuery,
      args: ({ props, model }) => ({
        archived: true,
        refresh: props.refreshNonce + model.localRefresh,
        teamId: props.activeTeamId ?? null,
        projectId: props.activeProjectId ?? null
      })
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
        optimisticRestoredIds: $.model.optimisticRestoredIds.filter((itemId) => itemId !== id)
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
        : $.evolve({ error: result.message }),
    ClickedOpenPalette: ($) => $.emit(SidebarEmit.RequestedOpenPalette()),
    ClickedOpenTeams: ($) => $.emit(SidebarEmit.RequestedOpenTeams()),
    ClickedOpenProjects: ($) => $.emit(SidebarEmit.RequestedOpenProjects()),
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
    ClickedOpenClaimCredits: ($) => $.emit(SidebarEmit.RequestedOpenClaimCredits()),
    ClickedRefreshUsage: ($) => $.emit(SidebarEmit.RequestedRefreshUsage()),
    RequestedTalkToBriefing: ($, { prompt }) =>
      $.emit(SidebarEmit.RequestedTalkToBriefing({ prompt })),
    RequestedFiveVersionsBriefing: ($, { prompt }) =>
      $.emit(SidebarEmit.RequestedFiveVersionsBriefing({ prompt })),
    RefreshedBriefings: ($) => $.evolve({ localRefresh: $.model.localRefresh + 1 })
  },
  view: (h, model) => {
    const extendedUi = h.props.extendedWorkspaceUi ?? ENABLE_WEB_EXTENDED_WORKSPACE_UI
    const teamsProjectsUi = ENABLE_TEAMS_AND_PROJECTS_UI || extendedUi
    const activeId = h.props.activeSessionId
    const activeRunning = h.props.activeSessionRunning ?? null
    const activeTeamId = h.props.activeTeamId ?? null
    const activeProjectId = h.props.activeProjectId ?? null
    const teams = h.props.teams ?? []
    const projects = h.props.projects ?? []
    const pendingInviteCount = h.props.pendingInvitationCount ?? 0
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

    const allConvs = AsyncResult.isSuccess(convResult)
      ? convResult.value.conversations.filter(
          (c) => c.archived !== true && isNonEmptyConversation(c) && c.isSideChat !== true
        )
      : []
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
        if (c.archived !== true || !isNonEmptyConversation(c) || c.isSideChat === true) continue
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
    const pinned = filtered.filter((c) => c.pinned && !runningConvIds.has(c.id))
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

    const renderExternalRow = (
      s: IntrospectSessionRecord,
      prefix: "working" | "tui"
    ) => {
      const metaParts = [s.harness, s.machineLabel]
      if (s.pid > 0) metaParts.push(`pid ${s.pid}`)
      else if (s.branch.length > 0) metaParts.push(s.branch)
      const isSelected = activeExternalId === s.id
      return SidebarSessionRow(h, {
        key: `${prefix}-${s.id}`,
        title: s.title || s.id,
        meta: metaParts.filter((p) => p.length > 0).join(" · "),
        badge: s.commandable ? undefined : "ro",
        active: isSelected,
        state: s.status === "running" ? "running" : "idle",
        testId: `sidebar-${prefix}-${s.id}`,
        onSelect: SidebarMessage.ClickedSelectExternal({ session: s })
      })
    }

    const teamSwitcherItems = [
      { value: PERSONAL_VALUE, label: "Personal" },
      ...teams.map((t) => ({ value: t.id, label: t.name }))
    ]

    const renderRow = (conv: ConversationSummary, variant: "default" | "working" = "default") => {
      const isActive = conv.id === activeId && activeExternalId === null
      const isRowRunning = variant === "working" ? true : isConvActivelyRunning(conv)
      const rowState: "idle" | "running" = isRowRunning ? "running" : "idle"
      const title = formatTitle(conv)
      const snoozed = isThreadSnoozed(conv, nowMs)
      const settled = isThreadSettled(conv)
      const unread = !isActive && isThreadUnread(conv)
      const menuOpen = model.openMenuConversationId === conv.id && variant === "default"
      const statusTag = snoozed && conv.snoozedUntilMs
        ? `Snoozed ${formatSnoozeUntilLabel(conv.snoozedUntilMs, nowMs)}`
        : settled
          ? "Settled"
          : conv.forkedFromConversationId
            ? "Fork"
            : undefined

      return h.div.key(variant === "working" ? `working-wrap-${conv.id}` : `row-wrap-${conv.id}`).children(
        SidebarSessionRow(h, {
          key: variant === "working" ? `working-conv-${conv.id}` : conv.id,
          title,
          meta: formatSessionMeta(conv, metaCtx),
          statusTag,
          unread,
          muted: settled || snoozed,
          active: isActive,
          state: rowState,
          testId: variant === "working" ? `sidebar-working-conv-${conv.id}` : `sidebar-conv-${conv.id}`,
          onSelect: SidebarMessage.ClickedSelect({ id: conv.id }),
          actions: [
            SidebarIconButton(h, {
              icon: "pin",
              size: "xs",
              active: conv.pinned,
              label: conv.pinned ? "Unpin session" : "Pin session",
              title: conv.pinned ? "Unpin" : "Pin",
              onClick: SidebarMessage.ClickedPin({ id: conv.id, title, pinned: conv.pinned })
            }),
            ...(extendedUi
              ? [
                  SidebarIconButton(h, {
                    icon: settled ? "rotate-ccw" : "check-circle",
                    size: "xs",
                    label: settled ? "Unsettle session" : "Settle session",
                    title: settled ? "Reopen settled thread" : "Settle thread",
                    testId: `sidebar-settle-${conv.id}`,
                    onClick: SidebarMessage.ClickedSettle({
                      id: conv.id,
                      title,
                      settled: !settled,
                      previousSettledAtMs: conv.settledAtMs ?? null
                    })
                  }),
                  SidebarIconButton(h, {
                    icon: "more-horizontal",
                    size: "xs",
                    active: menuOpen,
                    label: "Thread actions",
                    title: "Snooze, unread, archive & lifecycle actions",
                    testId: `sidebar-menu-btn-${conv.id}`,
                    onClick: SidebarMessage.ToggledRowMenu({ id: conv.id })
                  })
                ]
              : []),
            SidebarIconButton(h, {
              icon: "archive",
              size: "xs",
              label: "Archive session",
              title: "Archive",
              testId: `sidebar-archive-${conv.id}`,
              onClick: SidebarMessage.ClickedArchive({ id: conv.id, title })
            })
          ]
        }),
        extendedUi && menuOpen
          ? h.div
              .class("mx-1.5 my-1 rounded-lg border border-default bg-surface-elevated p-2 flex flex-col gap-1.5 text-xs")
              .attrs({
                role: "menu",
                "aria-label": `Lifecycle actions for ${title}`,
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
                        children: [Icon(h, { name: "bell", size: 11 }), "Wake now"]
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
                      children: [Icon(h, { name: "clock", size: 11 }), preset.label]
                    })
                  )
                ),
                h.div.class("flex items-center gap-1 pt-1 border-t border-subtle").children(
                  Input(h, {
                    value: model.customSnoozeInput,
                    placeholder: "Custom ISO (e.g. 2026-12-01T09:00)",
                    size: "xs",
                    variant: "outline",
                    ariaLabel: "Custom snooze timestamp",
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
                h.div.class("flex flex-wrap items-center justify-between gap-1 pt-1 border-t border-subtle").children(
                  Button(h, {
                    color: "secondary",
                    variant: "ghost",
                    size: "2xs",
                    attrs: { "data-testid": `sidebar-unread-toggle-${conv.id}` },
                    onClick: SidebarMessage.ClickedMarkReadToggle({
                      id: conv.id,
                      unread: !unread
                    }),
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
                    children:
                      conv.autoSettleOptOut === true
                        ? "Allow auto-settle"
                        : "Keep open (no auto-settle)"
                  })
                )
              )
          : null
      )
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

    return h.aside
      .class("overflow-x-hidden")
      .attrs({
        "data-slot": "sidebar",
        "data-workspace-landmark": "sidebar",
        tabindex: "-1",
        "aria-label": "Sessions",
        "data-testid": "workspace-sidebar"
      })
      .children(
        h.div.attrs({ "data-slot": "sidebar-header" }).children(
          h.div.attrs({ "data-slot": "sidebar-title-bar" }).children(
            teamsProjectsUi
              ? h.div.class("min-w-0 flex-1 pr-1").children(
                  Select(h, {
                    key: "sidebar-team-switcher",
                    props: {
                      value: activeTeamId ?? PERSONAL_VALUE,
                      items: teamSwitcherItems,
                      variant: "ghost",
                      size: "xs",
                      block: true,
                      ariaLabel: "Workspace context",
                      testId: "sidebar-team-switcher"
                    },
                    onEmit: {
                      Picked: ({ value }) => SidebarMessage.PickedTeamContext({ value })
                    }
                  })
                )
              : h.span
                  .class("oa-text-13")
                  .attrs({ "data-slot": "sidebar-title" })
                  .children("OpenAgents"),
            h.div.class("flex items-center gap-0.5 shrink-0").children(
              teamsProjectsUi && pendingInviteCount > 0
                ? Badge(h, {
                    color: "info",
                    variant: "soft",
                    size: "sm",
                    pill: true,
                    children: String(pendingInviteCount)
                  })
                : null,
              teamsProjectsUi
                ? SidebarIconButton(h, {
                    icon: "users",
                    label: "Manage Teams & Invitations",
                    title: "Teams & Members",
                    testId: "sidebar-teams-btn",
                    onClick: SidebarMessage.ClickedOpenTeams()
                  })
                : null,
              extendedUi
                ? SidebarIconButton(h, {
                    icon: "search",
                    label: "Open Command Palette",
                    title: "Command Palette (⌘K)",
                    testId: "sidebar-palette-btn",
                    onClick: SidebarMessage.ClickedOpenPalette()
                  })
                : null,
              SidebarIconButton(h, {
                icon: "x",
                label: "Close sidebar",
                title: "Close sidebar",
                mobileOnly: true,
                testId: "mobile-sidebar-close-btn",
                onClick: SidebarMessage.ClickedClose()
              })
            )
          ),

          h.ul
            .attrs({ "data-slot": "sidebar-menu", "data-density": "primary" })
            .children(
              SidebarPrimaryAction(h, {
                icon: "square-pen",
                label: "New Session",
                shortcut: "⌃N",
                testId: "sidebar-new-chat",
                onClick: SidebarMessage.ClickedNew()
              }),
              teamsProjectsUi && projects.length > 0
                ? SidebarPrimaryAction(h, {
                    icon: "layers",
                    label: "All Sessions",
                    active:
                      activeProjectId === null &&
                      (h.props.activeRouteTag === undefined ||
                        h.props.activeRouteTag === "ChatIndex" ||
                        h.props.activeRouteTag === "Conversation" ||
                        h.props.activeRouteTag === "LegacyConversation"),
                    testId: "sidebar-project-all",
                    onClick: SidebarMessage.ClickedSelectProject({ projectId: null })
                  })
                : null,
              (h.props.canPickLocalFolder ?? h.props.isDesktop)
                ? SidebarPrimaryAction(h, {
                    icon: "folder",
                    label: h.props.localFolderLabel || "Choose Folder…",
                    trailing:
                      h.props.localBranch && h.props.localBranch.length > 0
                        ? h.span
                            .class("oa-text-12 max-w-[5.5rem] truncate font-mono text-tertiary")
                            .children(h.props.localBranch)
                        : undefined,
                    testId: "sidebar-pick-folder-btn",
                    onClick: SidebarMessage.ClickedPickFolder()
                  })
                : null,
              teamsProjectsUi && h.props.showProjects !== false
                ? SidebarPrimaryAction(h, {
                    icon: "briefcase",
                    label: "Projects",
                    active:
                      h.props.activeRouteTag === "Projects" ||
                      h.props.activeRouteTag === "ProjectWorkspace",
                    trailing:
                      projects.length > 0
                        ? h.span
                            .class("oa-text-12 font-mono text-tertiary")
                            .children(String(projects.length))
                        : undefined,
                    testId: "sidebar-projects-btn",
                    onClick: SidebarMessage.ClickedOpenProjects()
                  })
                : null
            )
        ),

        h.div.attrs({ "data-slot": "sidebar-content-wrapper" }).children(
          h.div.attrs({ "data-slot": "sidebar-fade-top", "aria-hidden": "true" }),
          h.div.attrs({ "data-slot": "sidebar-content" }).children(
            model.lifecycleFilter === "briefings"
              ? BriefingsPanel(h, {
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
              : model.lifecycleFilter === "archived"
              ? SidebarGroup(h, {
                  key: "group-archived",
                  label: "Archived (Read-Only)",
                  icon: "archive",
                  count: filteredArchived.length,
                  collapsed: false,
                  emptyState: isArchivedLoading
                    ? h.div.class("flex items-center justify-center gap-2 py-6 text-xs text-tertiary").children(
                        LoadingIndicator(h, { size: 14, label: "Loading archive" }),
                        h.span("Loading archived threads…")
                      )
                    : h.div.class("px-1 py-4").children(
                        EmptyMessage(h, {
                          icon: "archive",
                          title: "Archive is empty",
                          description: "Archived threads appear here in read-only mode and can be restored anytime."
                        })
                      ),
                  children: filteredArchived.map((item) => {
                    const title = formatTitle(item)
                    return SidebarSessionRow(h, {
                      key: `archived-${item.id}`,
                      title,
                      meta: formatSessionMeta(item, metaCtx),
                      statusTag: "Archived",
                      muted: true,
                      active: item.id === activeId,
                      state: "idle",
                      testId: `sidebar-archived-${item.id}`,
                      onSelect: SidebarMessage.ClickedSelect({ id: item.id, archived: true }),
                      actions: [
                        SidebarIconButton(h, {
                          icon: "rotate-ccw",
                          size: "xs",
                          label: "Restore archived thread",
                          title: "Restore",
                          testId: `sidebar-restore-${item.id}`,
                          onClick: SidebarMessage.ClickedRestore({ id: item.id, title })
                        })
                      ]
                    })
                  })
                })
              : h.div.class("flex flex-col").children(
                  workingCount > 0 && model.lifecycleFilter === "active"
                    ? SidebarGroup(h, {
                        key: "group-working",
                        label: "Working",
                        count: workingCount,
                        collapsed: model.workingCollapsed,
                        onToggle: SidebarMessage.ToggledWorkingGroup(),
                        actions: [
                          SidebarIconButton(h, {
                            icon: "refresh",
                            size: "xs",
                            label: "Refresh active sessions",
                            title: "Refresh active sessions",
                            testId: "sidebar-working-refresh-btn",
                            onClick: SidebarMessage.ClickedRefreshIntrospect()
                          })
                        ],
                        children: [
                          ...runningConvs.map((conv) => renderRow(conv, "working")),
                          ...runningExternal.map((s) => renderExternalRow(s, "working"))
                        ]
                      })
                    : null,
                  teamsProjectsUi && projects.length > 0 && model.lifecycleFilter === "active"
                    ? SidebarGroup(h, {
                        key: "group-projects",
                        label: "Projects",
                        count: projects.length,
                        collapsed: model.projectsCollapsed,
                        onToggle: SidebarMessage.ToggledProjectsGroup(),
                        actions: [
                          SidebarIconButton(h, {
                            icon: "plus",
                            size: "xs",
                            label: "Manage Projects",
                            title: "Create or manage projects",
                            testId: "sidebar-add-project-btn",
                            onClick: SidebarMessage.ClickedOpenProjects()
                          })
                        ],
                        children: projects.map((proj) => {
                          const repoShort = shortRepoLabel(proj.githubRepo)
                          return SidebarPrimaryAction(h, {
                            icon: "folder",
                            label: proj.name,
                            active: activeProjectId === proj.id,
                            trailing:
                              repoShort.length > 0
                                ? h.span
                                    .class("oa-text-12 max-w-[6rem] truncate font-mono text-tertiary")
                                    .children(repoShort)
                                : undefined,
                            testId: `sidebar-project-${proj.id}`,
                            onClick: SidebarMessage.ClickedSelectProject({ projectId: proj.id })
                          })
                        })
                      })
                    : null,

                  isLoadingSessions
                    ? h.div
                        .attrs({ "data-testid": "sidebar-sessions-loading" })
                        .class("flex items-center justify-center gap-2 py-6 text-xs text-tertiary")
                        .children(
                          LoadingIndicator(h, { size: 14, label: "Loading sessions" }),
                          h.span("Loading sessions…")
                        )
                    : lifecycleFiltered.length === 0
                      ? h.div.class("px-1 py-4").children(
                          EmptyMessage(h, {
                            icon:
                              model.lifecycleFilter === "snoozed"
                                ? "clock"
                                : model.lifecycleFilter === "settled"
                                  ? "check-circle"
                                  : "inbox",
                            title:
                              model.lifecycleFilter === "snoozed"
                                ? "No snoozed threads"
                                : model.lifecycleFilter === "settled"
                                  ? "No settled threads"
                                  : activeProjectId
                                    ? "No sessions in this project"
                                    : "No sessions yet",
                            description:
                              model.lifecycleFilter === "snoozed"
                                ? "Snoozed threads auto-wake on approvals, errors, or new replies."
                                : model.lifecycleFilter === "settled"
                                  ? "Completed threads appear here after manual settle, PR merge, or inactivity."
                                  : "Click New Session or send a prompt to begin."
                          })
                        )
                      : h.div.class("flex flex-col").children(
                          pinned.length > 0
                            ? SidebarGroup(h, {
                                key: "group-pinned",
                                label: "Pinned",
                                count: pinned.length,
                                collapsed: model.pinnedCollapsed,
                                onToggle: SidebarMessage.ToggledPinnedGroup(),
                                children: pinned.map((conv) => renderRow(conv))
                              })
                            : null,
                          recent.length > 0 || showSearch || runningConvs.length === 0
                            ? (() => {
                                const recentPart = partitionRecentChats(recent, {
                                  nowMs,
                                  olderRevealed: model.olderRevealed,
                                  activeId,
                                  bypassCutoff:
                                    needle.length > 0 || model.lifecycleFilter !== "active"
                                })
                                return SidebarGroup(h, {
                                  key: "group-sessions",
                                  label:
                                    model.lifecycleFilter === "snoozed"
                                      ? "Snoozed"
                                      : model.lifecycleFilter === "settled"
                                        ? "Settled"
                                        : "Recent",
                                  count: recentPart.visible.length,
                                  collapsed: model.sessionsCollapsed,
                                  onToggle: SidebarMessage.ToggledSessionsGroup(),
                                  actionsAlwaysVisible: true,
                                  actions: [
                                    SidebarIconButton(h, {
                                      icon: "filter",
                                      size: "xs",
                                      active: showSearch,
                                      label: showSearch ? "Hide session filter" : "Filter sessions",
                                      title: showSearch ? "Hide filter" : "Filter sessions",
                                      testId: "sidebar-filter-toggle",
                                      onClick: SidebarMessage.ToggledSearch()
                                    })
                                  ],
                                  belowHeader: showSearch
                                    ? h.div.class("px-1 pt-1 pb-1.5").children(
                                        Input(h, {
                                          value: model.search,
                                          placeholder: "Filter sessions…",
                                          size: "xs",
                                          variant: "outline",
                                          clearable: true,
                                          startAdornment: Icon(h, { name: "filter", size: 13 }),
                                          ariaLabel: "Filter sessions",
                                          testId: "sidebar-search",
                                          onInput: (value) => SidebarMessage.UpdatedSearch({ value }),
                                          onClear: SidebarMessage.UpdatedSearch({ value: "" })
                                        })
                                      )
                                    : null,
                                  emptyState:
                                    needle.length > 0 && filtered.length === 0
                                      ? h.div.class("px-1 py-4").children(
                                          EmptyMessage(h, {
                                            icon: "inbox",
                                            title: "No matching sessions",
                                            description: "Try another filter or start a new session."
                                          })
                                        )
                                      : undefined,
                                  children: [
                                    ...(recentPart.visible.length === 0 &&
                                    recentPart.remainingOlder > 0
                                      ? [
                                          h.div
                                            .key("recent-empty-12h")
                                            .class("px-2.5 py-2 text-xs text-tertiary")
                                            .children("No chats in the last 12 hours")
                                        ]
                                      : recentPart.visible.map((conv) => renderRow(conv))),
                                    ...(recentPart.remainingOlder > 0
                                      ? [
                                          h.div
                                            .key("sidebar-load-more-older")
                                            .class("px-1 pt-1.5 pb-1")
                                            .children(
                                              Button(h, {
                                                color: "secondary",
                                                variant: "ghost",
                                                size: "xs",
                                                block: true,
                                                className:
                                                  "!justify-start text-tertiary hover:text-primary",
                                                attrs: { "data-testid": "sidebar-load-more-btn" },
                                                onClick: SidebarMessage.ClickedLoadMoreOlder(),
                                                children:
                                                  recentPart.remainingOlder > recentPart.nextLoadCount
                                                    ? `Load ${recentPart.nextLoadCount} more (${recentPart.remainingOlder} older)`
                                                    : `Load ${recentPart.remainingOlder} older`
                                              })
                                            )
                                        ]
                                      : [])
                                  ]
                                })
                              })()
                            : null
                        ),
                  extendedUi && tuiSessions.length > 0 && model.lifecycleFilter === "active"
                    ? SidebarGroup(h, {
                        key: "group-tui",
                        label: "TUI & Terminal",
                        count: tuiSessions.length,
                        collapsed: model.tuiCollapsed,
                        onToggle: SidebarMessage.ToggledTuiGroup(),
                        actions: [
                          SidebarIconButton(h, {
                            icon: "refresh",
                            size: "xs",
                            label: "Refresh terminal sessions",
                            title: "Refresh terminal sessions",
                            testId: "sidebar-tui-refresh-btn",
                            onClick: SidebarMessage.ClickedRefreshIntrospect()
                          })
                        ],
                        children: tuiSessions.map((s) => renderExternalRow(s, "tui"))
                      })
                    : null
                )
          ),
          h.div.attrs({ "data-slot": "sidebar-fade-bottom", "aria-hidden": "true" })
        ),

        extendedUi
          ? SidebarLifecycleShelf(h, {
              testId: "sidebar-lifecycle-filter",
              ariaLabel: "Thread lifecycle filter",
              items: [
                {
                  value: "active",
                  label: "Active",
                  icon: "inbox",
                  count: activeCount,
                  active: model.lifecycleFilter === "active",
                  testId: "sidebar-filter-active",
                  onClick: SidebarMessage.SelectedLifecycleFilter({ filter: "active" })
                },
                {
                  value: "snoozed",
                  label: "Snoozed",
                  icon: "clock",
                  count: snoozedCount,
                  active: model.lifecycleFilter === "snoozed",
                  testId: "sidebar-filter-snoozed",
                  onClick: SidebarMessage.SelectedLifecycleFilter({ filter: "snoozed" })
                },
                {
                  value: "settled",
                  label: "Settled",
                  icon: "check-circle",
                  count: settledCount,
                  active: model.lifecycleFilter === "settled",
                  testId: "sidebar-filter-settled",
                  onClick: SidebarMessage.SelectedLifecycleFilter({ filter: "settled" })
                },
                {
                  value: "archived",
                  label: "Archive",
                  icon: "archive",
                  count: archivedCount,
                  active: model.lifecycleFilter === "archived",
                  testId: "sidebar-filter-archived",
                  onClick: SidebarMessage.SelectedLifecycleFilter({ filter: "archived" })
                },
                {
                  value: "briefings",
                  label: "Briefings",
                  icon: "radio",
                  count: briefingsUnreadCount,
                  active: model.lifecycleFilter === "briefings",
                  testId: "sidebar-filter-briefings",
                  onClick: SidebarMessage.SelectedLifecycleFilter({ filter: "briefings" })
                }
              ]
            })
          : null,

        h.div.attrs({ "data-slot": "sidebar-footer" }).children(
          UsageStrip(h, {
            summary: h.props.usageSummary ?? null,
            contextPct: h.props.sessionContextPct ?? 0,
            creditsMicros: h.props.creditsMicros ?? null,
            creditsExpiresAtMs: h.props.creditsExpiresAtMs ?? null,
            starterClaimed: h.props.starterClaimed,
            starterCapReached: h.props.starterCapReached,
            signedIn: h.props.signedIn,
            onOpenDetails: SidebarMessage.ClickedOpenUsage(),
            onClaimCredits: SidebarMessage.ClickedOpenClaimCredits(),
            onRefresh: SidebarMessage.ClickedRefreshUsage()
          }),
          h.props.workosEnabled && h.props.authChecked
            ? h.props.signedIn
              ? SidebarAccountMenu(h, {
                  key: "sidebar-account-menu",
                  props: {
                    userLabel: h.props.userLabel || h.props.userEmail || "Account",
                    userEmail: h.props.userEmail ?? null,
                    initials: getInitials(h.props.userLabel || h.props.userEmail || "Account"),
                    theme: h.props.theme ?? "dark",
                    creditsBadge: h.props.creditsBadge ?? null,
                    appVersion: h.props.appVersion ?? null,
                    showTeams: teamsProjectsUi,
                    ...(h.props.envCount !== undefined ? { envCount: h.props.envCount } : {}),
                    testId: "sidebar-account-menu-trigger"
                  },
                  onEmit: {
                    Picked: ({ action }) => SidebarMessage.PickedAccountMenuAction({ action })
                  }
                })
              : h.props.isDesktop
                ? SidebarFooterRow(h, {
                    onClick: SidebarMessage.ClickedDesktopSignIn(),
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
        )
      )
  }
})
