import { Schema } from "effect"

export const DEFAULT_PARENT_REQUEST_TTL_MS = 15 * 60 * 1000

export const PARENT_PERMISSION_SCOPES = [
  "one_time_world",
  "standing_world",
  "standing_host"
] as const
export const ParentPermissionScopeSchema = Schema.Literals(PARENT_PERMISSION_SCOPES)
export type ParentPermissionScope = typeof ParentPermissionScopeSchema.Type

export const ParentPermissionGrantSchema = Schema.Struct({
  grantId: Schema.String,
  parentContact: Schema.String,
  childActorId: Schema.String,
  scope: ParentPermissionScopeSchema,
  worldId: Schema.optional(Schema.String),
  hostActorId: Schema.optional(Schema.String),
  grantedAtMs: Schema.Number,
  expiresAtMs: Schema.optional(Schema.Number),
  revokedAtMs: Schema.optional(Schema.Number)
})
export type ParentPermissionGrant = typeof ParentPermissionGrantSchema.Type

export const PARENT_AUDIT_ACTIONS = [
  "requested",
  "approved",
  "denied",
  "joined",
  "revoked"
] as const
export const ParentAuditActionSchema = Schema.Literals(PARENT_AUDIT_ACTIONS)
export type ParentAuditAction = typeof ParentAuditActionSchema.Type

export const ParentAuditEventSchema = Schema.Struct({
  eventId: Schema.String,
  childActorId: Schema.String,
  childName: Schema.String,
  worldId: Schema.String,
  worldName: Schema.String,
  hostActorId: Schema.String,
  hostName: Schema.String,
  action: ParentAuditActionSchema,
  wallTimeMs: Schema.Number
})
export type ParentAuditEvent = typeof ParentAuditEventSchema.Type

export const NOTIFICATION_CHANNELS = [
  "push",
  "email",
  "sms",
  "magic_link"
] as const
export const NotificationChannelSchema = Schema.Literals(NOTIFICATION_CHANNELS)
export type NotificationChannel = typeof NotificationChannelSchema.Type

export interface ParentGrantQuery {
  readonly childActorId: string
  readonly worldId: string
  readonly hostActorId?: string | undefined
  readonly nowMs?: number | undefined
}

export const isParentGrantActive = (
  grant: ParentPermissionGrant,
  nowMs: number = Date.now()
): boolean => {
  if (grant.revokedAtMs !== undefined) return false
  if (grant.expiresAtMs !== undefined && nowMs >= grant.expiresAtMs) return false
  return true
}

export const grantMatchesWorldSession = (
  grant: ParentPermissionGrant,
  session: {
    readonly childActorId: string
    readonly worldId: string
    readonly hostActorId?: string | undefined
  }
): boolean => {
  if (grant.childActorId !== session.childActorId) return false
  switch (grant.scope) {
    case "one_time_world":
    case "standing_world":
      return grant.worldId !== undefined && grant.worldId === session.worldId
    case "standing_host":
      return (
        grant.hostActorId !== undefined &&
        session.hostActorId !== undefined &&
        grant.hostActorId === session.hostActorId
      )
  }
}

export const findActiveParentGrant = (
  grants: ReadonlyArray<ParentPermissionGrant>,
  query: ParentGrantQuery
): ParentPermissionGrant | undefined => {
  const nowMs = query.nowMs ?? Date.now()
  return grants.find(
    (grant) =>
      isParentGrantActive(grant, nowMs) &&
      grantMatchesWorldSession(grant, {
        childActorId: query.childActorId,
        worldId: query.worldId,
        hostActorId: query.hostActorId
      })
  )
}

export const hasActiveParentGrant = (
  grants: ReadonlyArray<ParentPermissionGrant>,
  query: ParentGrantQuery
): boolean => findActiveParentGrant(grants, query) !== undefined

export const isParentRequestExpired = (
  request: { readonly createdAtMs: number; readonly expiresAtMs?: number | undefined },
  nowMs: number = Date.now(),
  defaultTtlMs: number = DEFAULT_PARENT_REQUEST_TTL_MS
): boolean => {
  const deadline = request.expiresAtMs ?? request.createdAtMs + defaultTtlMs
  return nowMs >= deadline
}
