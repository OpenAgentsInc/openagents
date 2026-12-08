/**
 * Granular visibility and permission policy for conversations and ATIF traces
 * inside personal workspaces and Teams (#14513).
 *
 * Dependency-free so Convex V8 functions, Node control-plane stores, MCP servers,
 * and browser clients evaluate the exact same access rules without drift.
 */
import { Schema } from "effect"

export const CONVERSATION_ACCESS_VALUES = ["private", "people", "team"] as const
export type ConversationAccess = (typeof CONVERSATION_ACCESS_VALUES)[number]

export const ConversationAccessSchema = Schema.Literals(CONVERSATION_ACCESS_VALUES)

export type ConversationTeamRole = "owner" | "admin" | "member" | "viewer"

export interface ConversationAccessSubject {
  readonly accountId: string
  readonly teamId?: string | null | undefined
  readonly access?: ConversationAccess | null | undefined
  readonly memberAccountIds?: ReadonlyArray<string> | null | undefined
  readonly isShared?: boolean | null | undefined
  readonly deleting?: boolean | null | undefined
}

export interface ConversationPermission {
  readonly canRead: boolean
  readonly canWrite: boolean
}

const NO_PERMISSION: ConversationPermission = { canRead: false, canWrite: false }

export const isConversationAccess = (value: unknown): value is ConversationAccess =>
  value === "private" || value === "people" || value === "team"

/**
 * Resolves the effective visibility mode for a conversation or trace:
 * - Personal rows (`teamId` empty/unset) are always `"private"` (unless link-shared via `isShared`).
 * - Team rows (`teamId` set) default to `"team"` when `access` is omitted so pre-existing
 *   team conversations preserve backwards compatibility.
 */
export const effectiveConversationAccess = (doc: {
  readonly teamId?: string | null | undefined
  readonly access?: ConversationAccess | null | undefined
}): ConversationAccess => {
  const cleanTeam = (doc.teamId ?? "").trim()
  if (cleanTeam.length === 0) return "private"
  if (isConversationAccess(doc.access)) return doc.access
  return "team"
}

/**
 * Normalizes the stored `memberAccountIds` array:
 * - Empty for `"team"` and `"private"` modes.
 * - For `"people"`, starts with `ownerAccountId` followed by unique trimmed member IDs.
 */
export const normalizeConversationMembers = (
  access: ConversationAccess,
  memberAccountIds: ReadonlyArray<string> | null | undefined,
  ownerAccountId: string
): ReadonlyArray<string> => {
  if (access !== "people") return []
  const out: Array<string> = []
  const cleanOwner = ownerAccountId.trim()
  if (cleanOwner.length > 0) out.push(cleanOwner)
  for (const raw of memberAccountIds ?? []) {
    const id = raw.trim()
    if (id.length > 0 && !out.includes(id)) {
      out.push(id)
    }
  }
  return out
}

/**
 * Evaluates direct read/write permission for `callerAccountId`.
 *
 * `callerTeamRole` is the caller's current active role in `doc.teamId`, or `null`
 * when `doc.teamId` is unset or the caller is not an active member of that team.
 * Removed former team members have `callerTeamRole === null` and are denied even
 * if their `accountId` still appears in `doc.memberAccountIds`.
 */
export const conversationPermission = (
  doc: ConversationAccessSubject,
  callerAccountId: string,
  callerTeamRole: ConversationTeamRole | null
): ConversationPermission => {
  const caller = callerAccountId.trim()
  if (doc.deleting === true || caller.length === 0) return NO_PERMISSION

  const cleanTeam = (doc.teamId ?? "").trim()
  if (cleanTeam.length === 0) {
    if (doc.accountId === caller) return { canRead: true, canWrite: true }
    if (doc.isShared === true) return { canRead: true, canWrite: false }
    return NO_PERMISSION
  }

  if (callerTeamRole === null) {
    if (doc.isShared === true) return { canRead: true, canWrite: false }
    return NO_PERMISSION
  }

  const canWrite = callerTeamRole !== "viewer"
  const access = effectiveConversationAccess(doc)

  if (access === "private") {
    if (doc.accountId === caller) return { canRead: true, canWrite }
    if (doc.isShared === true) return { canRead: true, canWrite: false }
    return NO_PERMISSION
  }

  if (access === "people") {
    const inPeopleList =
      doc.accountId === caller || (doc.memberAccountIds ?? []).includes(caller)
    if (inPeopleList) return { canRead: true, canWrite }
    if (doc.isShared === true) return { canRead: true, canWrite: false }
    return NO_PERMISSION
  }

  return { canRead: true, canWrite }
}

/**
 * Determines whether a conversation or trace may appear in list/sidebar queries,
 * project workspace thread lists, search results, or `pro_context_select` RAG candidates.
 *
 * Unlike direct-link `conversationPermission`, `isShared: true` NEVER causes another
 * person's `"private"` or `"people"` conversation to leak into teammates' sidebars or RAG.
 */
export const canListConversationInScope = (
  doc: ConversationAccessSubject,
  callerAccountId: string,
  callerTeamRole: ConversationTeamRole | null
): boolean => {
  const caller = callerAccountId.trim()
  if (doc.deleting === true || caller.length === 0) return false

  const cleanTeam = (doc.teamId ?? "").trim()
  if (cleanTeam.length === 0) {
    return doc.accountId === caller
  }

  if (callerTeamRole === null) return false

  const access = effectiveConversationAccess(doc)
  if (access === "team") return true
  if (access === "private") return doc.accountId === caller
  return doc.accountId === caller || (doc.memberAccountIds ?? []).includes(caller)
}
