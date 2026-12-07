/**
 * The app's projects data: what the desktop and mobile app keeps in its own
 * model, and the parsers for what the native bridge returns.
 */
import { Schema } from "effect"
import { parseRepoSpec } from "@openagentsinc/shared/environments.ts"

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
