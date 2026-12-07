/**
 * Who can see and change a team doc, and the size limits of its fields
 * (docs/team-docs/README.md). Dependency-free: the Convex functions and the
 * in-memory server store both decide with these, so the two cannot drift.
 */
import { TEAM_DOC_IMAGE_MAX_BYTES, TEAM_DOC_TITLE_MAX, isTeamDocImageMimeType, type TeamDocAccess } from "./team-docs"

export type TeamDocRole = "owner" | "admin" | "member" | "viewer"

/** Largest stored document, in UTF-8 bytes. A Convex document holds 1 MiB. */
export const TEAM_DOC_JSON_MAX_BYTES = 900_000
/** Most steps one `pushSteps` call may carry. */
export const TEAM_DOC_STEPS_PER_PUSH_MAX = 200

export interface TeamDocAccessSubject {
  readonly access: TeamDocAccess
  readonly memberAccountIds: ReadonlyArray<string>
  readonly createdByAccountId: string
}

export interface TeamDocPermission {
  readonly canRead: boolean
  readonly canWrite: boolean
}

const NO_ACCESS: TeamDocPermission = { canRead: false, canWrite: false }

/**
 * `role` is the caller's role in the doc's team, or null when they are not a
 * member. Owners and admins get nothing extra on a `people` doc.
 */
export const teamDocPermission = (
  doc: TeamDocAccessSubject,
  accountId: string,
  role: TeamDocRole | null
): TeamDocPermission => {
  if (role === null) return NO_ACCESS
  if (
    doc.access === "people" &&
    doc.createdByAccountId !== accountId &&
    !doc.memberAccountIds.includes(accountId)
  ) {
    return NO_ACCESS
  }
  return { canRead: true, canWrite: role !== "viewer" }
}

/** Trimmed title, or null when it is not 1 to 120 characters. */
export const normalizeTeamDocTitle = (title: string): string | null => {
  const clean = title.trim()
  return clean.length >= 1 && clean.length <= TEAM_DOC_TITLE_MAX ? clean : null
}

/**
 * The stored member list: empty for a `team` doc; for a `people` doc the
 * creator first, then the other listed accounts, without repeats.
 */
export const normalizeTeamDocMembers = (
  access: TeamDocAccess,
  memberAccountIds: ReadonlyArray<string>,
  createdByAccountId: string
): ReadonlyArray<string> => {
  if (access === "team") return []
  const out = [createdByAccountId]
  for (const raw of memberAccountIds) {
    const id = raw.trim()
    if (id.length > 0 && !out.includes(id)) out.push(id)
  }
  return out
}

export const teamDocJsonByteLength = (docJson: string): number => new TextEncoder().encode(docJson).length

/** Null when the image may be attached, otherwise why not. */
export const teamDocImageProblem = (mimeType: string, byteLength: number): string | null => {
  if (!isTeamDocImageMimeType(mimeType)) return "Images must be PNG, JPEG, WebP or GIF."
  if (!Number.isFinite(byteLength) || byteLength <= 0) return "The image is empty."
  if (byteLength > TEAM_DOC_IMAGE_MAX_BYTES) return "Images can be at most 10 MB."
  return null
}
