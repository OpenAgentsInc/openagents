import { describe, expect, it } from "vitest"
import { Schema } from "effect"
import {
  DEFAULT_PARENT_REQUEST_TTL_MS,
  NotificationChannelSchema,
  ParentAuditEventSchema,
  ParentPermissionGrantSchema,
  ParentPermissionScopeSchema,
  findActiveParentGrant,
  grantMatchesWorldSession,
  hasActiveParentGrant,
  isParentGrantActive,
  isParentRequestExpired,
  type ParentPermissionGrant
} from "./index.ts"

describe("@openagentsinc/worlds — family-permissions schemas & pure evaluators", () => {
  it("validates ParentPermissionScope, Grant, AuditEvent, and NotificationChannel schemas", () => {
    expect(Schema.decodeUnknownSync(ParentPermissionScopeSchema)("one_time_world")).toBe("one_time_world")
    expect(Schema.decodeUnknownSync(ParentPermissionScopeSchema)("standing_world")).toBe("standing_world")
    expect(Schema.decodeUnknownSync(ParentPermissionScopeSchema)("standing_host")).toBe("standing_host")
    expect(() => Schema.decodeUnknownSync(ParentPermissionScopeSchema)("unlimited")).toThrow()

    expect(Schema.decodeUnknownSync(NotificationChannelSchema)("push")).toBe("push")
    expect(Schema.decodeUnknownSync(NotificationChannelSchema)("email")).toBe("email")
    expect(Schema.decodeUnknownSync(NotificationChannelSchema)("sms")).toBe("sms")
    expect(Schema.decodeUnknownSync(NotificationChannelSchema)("magic_link")).toBe("magic_link")

    const grant = Schema.decodeUnknownSync(ParentPermissionGrantSchema)({
      grantId: "pg_1",
      parentContact: "parent@example.com",
      childActorId: "child_1",
      scope: "standing_world",
      worldId: "w_alpha",
      hostActorId: "host_1",
      grantedAtMs: 1_000
    })
    expect(grant.scope).toBe("standing_world")

    const audit = Schema.decodeUnknownSync(ParentAuditEventSchema)({
      eventId: "pa_1",
      childActorId: "child_1",
      childName: "Alex",
      worldId: "w_alpha",
      worldName: "Outpost Alpha",
      hostActorId: "host_1",
      hostName: "Host One",
      action: "approved",
      wallTimeMs: 1_000
    })
    expect(audit.action).toBe("approved")
  })

  it("evaluates one_time_world, standing_world, standing_host, expiry, and revocation", () => {
    const grants: ReadonlyArray<ParentPermissionGrant> = [
      {
        grantId: "pg_once",
        parentContact: "parent@example.com",
        childActorId: "child_1",
        scope: "one_time_world",
        worldId: "w_one",
        grantedAtMs: 1_000,
        expiresAtMs: 5_000
      },
      {
        grantId: "pg_world",
        parentContact: "parent@example.com",
        childActorId: "child_1",
        scope: "standing_world",
        worldId: "w_stand",
        grantedAtMs: 1_000
      },
      {
        grantId: "pg_host",
        parentContact: "parent@example.com",
        childActorId: "child_1",
        scope: "standing_host",
        hostActorId: "host_trusted",
        grantedAtMs: 1_000
      },
      {
        grantId: "pg_revoked",
        parentContact: "parent@example.com",
        childActorId: "child_1",
        scope: "standing_world",
        worldId: "w_revoked",
        grantedAtMs: 1_000,
        revokedAtMs: 1_500
      }
    ]

    expect(
      hasActiveParentGrant(grants, {
        childActorId: "child_1",
        worldId: "w_one",
        nowMs: 2_000
      })
    ).toBe(true)

    expect(
      hasActiveParentGrant(grants, {
        childActorId: "child_1",
        worldId: "w_one",
        nowMs: 5_000
      })
    ).toBe(false)

    expect(
      hasActiveParentGrant(grants, {
        childActorId: "child_1",
        worldId: "w_stand",
        nowMs: 999_999
      })
    ).toBe(true)

    expect(
      hasActiveParentGrant(grants, {
        childActorId: "child_1",
        worldId: "w_any_new_world",
        hostActorId: "host_trusted",
        nowMs: 2_000
      })
    ).toBe(true)

    expect(
      hasActiveParentGrant(grants, {
        childActorId: "child_1",
        worldId: "w_any_new_world",
        hostActorId: "host_other",
        nowMs: 2_000
      })
    ).toBe(false)

    expect(
      hasActiveParentGrant(grants, {
        childActorId: "child_1",
        worldId: "w_revoked",
        nowMs: 2_000
      })
    ).toBe(false)

    expect(
      hasActiveParentGrant(grants, {
        childActorId: "child_other",
        worldId: "w_stand",
        hostActorId: "host_trusted",
        nowMs: 2_000
      })
    ).toBe(false)

    expect(
      findActiveParentGrant(grants, {
        childActorId: "child_1",
        worldId: "w_new",
        hostActorId: "host_trusted",
        nowMs: 2_000
      })?.grantId
    ).toBe("pg_host")

    expect(isParentGrantActive(grants[3]!, 2_000)).toBe(false)
    expect(
      grantMatchesWorldSession(grants[2]!, {
        childActorId: "child_1",
        worldId: "w_new",
        hostActorId: "host_trusted"
      })
    ).toBe(true)
  })

  it("detects expired approval requests using explicit expiresAtMs or default TTL", () => {
    expect(isParentRequestExpired({ createdAtMs: 1_000, expiresAtMs: 2_000 }, 1_999)).toBe(false)
    expect(isParentRequestExpired({ createdAtMs: 1_000, expiresAtMs: 2_000 }, 2_000)).toBe(true)
    expect(
      isParentRequestExpired({ createdAtMs: 1_000 }, 1_000 + DEFAULT_PARENT_REQUEST_TTL_MS - 1)
    ).toBe(false)
    expect(
      isParentRequestExpired({ createdAtMs: 1_000 }, 1_000 + DEFAULT_PARENT_REQUEST_TTL_MS)
    ).toBe(true)
  })
})
