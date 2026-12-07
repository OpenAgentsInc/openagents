/**
 * Wire types for team docs (docs/team-docs/README.md). Dependency-free.
 */

export type TeamDocAccess = "team" | "people"
export type TeamDocActorKind = "human" | "agent"

export const TEAM_DOC_TITLE_MAX = 120
export const TEAM_DOC_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const TEAM_DOC_IMAGE_MIME_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"] as const
export const TEAM_DOC_STEPS_KEPT = 2000
/** `stepJson` of a step that replaced the whole content; clients reload the doc. */
export const TEAM_DOC_RESET_STEP = "reset"

export const isTeamDocImageMimeType = (mimeType: string): boolean =>
  (TEAM_DOC_IMAGE_MIME_TYPES as ReadonlyArray<string>).includes(mimeType)

export interface TeamDocSummary {
  readonly docId: string
  readonly teamId: string
  readonly title: string
  readonly access: TeamDocAccess
  readonly updatedMs: number
  /** Display name or email of the last editor, when known. */
  readonly updatedByName: string | null
}

export interface TeamDocImage {
  readonly imageId: string
  readonly url: string
  readonly mimeType: string
}

export interface TeamDocDetail extends TeamDocSummary {
  readonly memberAccountIds: ReadonlyArray<string>
  /** ProseMirror JSON of the current document, as a string. */
  readonly docJson: string
  readonly version: number
  readonly canWrite: boolean
  readonly archived: boolean
  readonly createdByAccountId: string
  readonly images: ReadonlyArray<TeamDocImage>
}

export interface TeamDocStep {
  /** The version this step produces. */
  readonly version: number
  readonly stepJson: string
  readonly clientId: string
  /** Whether a human or an agent acting for a signed-in user made this step. */
  readonly actorKind?: TeamDocActorKind | undefined
  readonly actorLabel?: string | undefined
  readonly agentRunId?: string | undefined
}

export interface TeamDocStepsSince {
  readonly version: number
  readonly steps: ReadonlyArray<TeamDocStep>
}

export interface TeamDocPushResult {
  /** False when `version` was stale; fetch the new steps, rebase and retry. */
  readonly ok: boolean
  readonly version: number
}

export interface TeamDocApplyEditResult {
  readonly ok: boolean
  readonly version: number
  readonly stepsApplied: number
}

/** The empty document: one empty paragraph. */
export const EMPTY_TEAM_DOC_JSON = JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] })
