// The app's teams and projects state for chat-centric workflows, sidebar
// project folders, and workspace context syncing.
import { Schema } from "effect"
import { parseRepoSpec } from "@openagentsinc/shared/environments.ts"
import { SPLINE_GRAPH_INITIAL_STATE, SplineGraphState } from "@openagentsinc/ui"

export const AppProjectItem = Schema.Struct({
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
export type AppProjectItem = typeof AppProjectItem.Type

export const AppProjectThreadItem = Schema.Struct({
  conversationId: Schema.String,
  title: Schema.String,
  status: Schema.String,
  triageState: Schema.String,
  branchName: Schema.String,
  model: Schema.String,
  pendingQuestion: Schema.String,
  updatedAtMs: Schema.Number
})
export type AppProjectThreadItem = typeof AppProjectThreadItem.Type

export const AppProjectWorkspaceData = Schema.Struct({
  project: AppProjectItem,
  coordinatorConversationId: Schema.String,
  threads: Schema.Array(AppProjectThreadItem),
  totalThreads: Schema.Number,
  workingThreads: Schema.Number,
  waitingThreads: Schema.Number,
  reviewThreads: Schema.Number
})
export type AppProjectWorkspaceData = typeof AppProjectWorkspaceData.Type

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

export const AppWorkspaceView = Schema.Literals(["chat"])
export type AppWorkspaceView = typeof AppWorkspaceView.Type

/** The Docs place: the team whose docs are open, the open doc, and what the header shows for it. */
export const AppDocsState = Schema.Struct({
  teamId: Schema.String,
  /** Null shows the list. */
  docId: Schema.NullOr(Schema.String),
  title: Schema.String,
  sync: Schema.Literals(["idle", "saving", "offline", "rejected"]),
  shareOpen: Schema.Boolean
})
export type AppDocsState = typeof AppDocsState.Type

export const INITIAL_APP_DOCS_STATE: AppDocsState = {
  teamId: "",
  docId: null,
  title: "",
  sync: "idle",
  shareOpen: false
}

/**
 * What the Teams map keeps between draws: the graph's selection, the open
 * details and the open invite sheet. The view is in `../pages/TeamsPage.ts`.
 */
export const TeamsMapState = Schema.Struct({
  graph: SplineGraphState,
  detailsOpen: Schema.Boolean,
  advancedOpen: Schema.Boolean,
  inviteOpen: Schema.Boolean
})
export type TeamsMapState = typeof TeamsMapState.Type

export const TEAMS_MAP_INITIAL_STATE: TeamsMapState = {
  graph: SPLINE_GRAPH_INITIAL_STATE,
  detailsOpen: false,
  advancedOpen: false,
  inviteOpen: false
}

/** The team a selected map node names, or null. */
export const teamIdOfNode = (nodeId: string | null): string | null =>
  nodeId !== null && nodeId.startsWith("team:") ? nodeId.slice(5) : null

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
  teamsMap: TeamsMapState,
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
  threadDraftPrompt: Schema.String,
  threadFormOpen: Schema.Boolean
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

  teamsMap: TEAMS_MAP_INITIAL_STATE,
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
  threadDraftPrompt: "",
  threadFormOpen: false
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

const bool = (rec: Record<string, unknown>, key: string, fallback = false): boolean =>
  typeof rec[key] === "boolean" ? (rec[key] as boolean) : fallback

export const parseAppProjectItem = (raw: unknown): AppProjectItem | null => {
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

export const parseAppProjectThreadItem = (raw: unknown): AppProjectThreadItem | null => {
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

export const parseAppProjectWorkspace = (raw: unknown): AppProjectWorkspaceData | null => {
  const rec = asRecord(raw)
  if (!rec) return null
  const ws = asRecord(rec["workspace"]) ?? rec
  const project = parseAppProjectItem(ws["project"])
  if (!project) return null
  const threads = Array.isArray(ws["threads"])
    ? ws["threads"]
        .map(parseAppProjectThreadItem)
        .filter((t): t is AppProjectThreadItem => t !== null)
    : []
  const usage = asRecord(ws["usage"])
  const workingCount = threads.filter(
    (t) => t.triageState === "working" || t.status === "running"
  ).length
  const waitingCount = threads.filter((t) => t.triageState === "waiting_on_user").length
  const reviewCount = threads.filter((t) => t.triageState === "ready_for_review").length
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
