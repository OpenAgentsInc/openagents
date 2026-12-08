import { describe, expect, it } from "vitest"
import { Schema } from "effect"
import {
  OpenWindowSchema,
  WorldScheduleSchema,
  applyWorldCommand,
  createWorldState,
  enforceScheduledWorldClose,
  evaluateWorldSchedule,
  fromWorldSnapshot,
  isWorldOpenAt,
  joinOrResumePlayer,
  toWorldSnapshot,
  type WorldSchedule
} from "./index.ts"

const utc = (iso: string): number => Date.parse(iso)

describe("@openagentsinc/worlds — Scheduled Open Hours & Automated Lock Enforcement", () => {
  it("validates OpenWindowSchema and WorldScheduleSchema constraints", () => {
    const valid = Schema.decodeUnknownSync(WorldScheduleSchema)({
      timezone: "America/Chicago",
      windows: [{ dayOfWeek: 1, startMinute: 900, endMinute: 1080 }],
      warningLeadMinutes: 10
    })
    expect(valid.timezone).toBe("America/Chicago")
    expect(valid.warningLeadMinutes).toBe(10)

    const validDefaultLead = Schema.decodeUnknownSync(WorldScheduleSchema)({
      timezone: "UTC",
      windows: [{ dayOfWeek: 0, startMinute: 0, endMinute: 1440 }]
    })
    expect(validDefaultLead.warningLeadMinutes).toBeUndefined()

    expect(() =>
      Schema.decodeUnknownSync(OpenWindowSchema)({ dayOfWeek: 7, startMinute: 60, endMinute: 120 })
    ).toThrow()
    expect(() =>
      Schema.decodeUnknownSync(OpenWindowSchema)({ dayOfWeek: 1, startMinute: 120, endMinute: 120 })
    ).toThrow()
    expect(() =>
      Schema.decodeUnknownSync(OpenWindowSchema)({ dayOfWeek: 1, startMinute: 0, endMinute: 1441 })
    ).toThrow()
    expect(() =>
      Schema.decodeUnknownSync(WorldScheduleSchema)({
        timezone: "Mars/Olympus_Mons",
        windows: [{ dayOfWeek: 1, startMinute: 60, endMinute: 120 }]
      })
    ).toThrow()
  })

  it("evaluates UTC window boundaries, warning lead time, next-open calculation, and empty schedules", () => {
    // 2026-01-05 is Monday (dayOfWeek = 1)
    const schedule: WorldSchedule = {
      timezone: "UTC",
      windows: [{ dayOfWeek: 1, startMinute: 900, endMinute: 1020 }], // Mon 15:00-17:00 UTC
      warningLeadMinutes: 5
    }

    // 1 minute before opening
    const before = evaluateWorldSchedule(schedule, utc("2026-01-05T14:59:00Z"))
    expect(before.isOpen).toBe(false)
    expect(before.inClosingWarning).toBe(false)
    expect(before.minutesUntilClose).toBeNull()
    expect(before.nextOpenAtMs).toBe(utc("2026-01-05T15:00:00Z"))

    // Exact opening boundary
    const atOpen = evaluateWorldSchedule(schedule, utc("2026-01-05T15:00:00Z"))
    expect(atOpen.isOpen).toBe(true)
    expect(atOpen.inClosingWarning).toBe(false)
    expect(atOpen.minutesUntilClose).toBe(120)
    expect(atOpen.nextOpenAtMs).toBe(utc("2026-01-12T15:00:00Z"))

    // 1 second before closing warning starts
    const preWarn = evaluateWorldSchedule(schedule, utc("2026-01-05T16:54:59Z"))
    expect(preWarn.isOpen).toBe(true)
    expect(preWarn.inClosingWarning).toBe(false)
    expect(preWarn.minutesUntilClose).toBe(6)

    // Exact closing warning boundary (5 minutes remaining)
    const atWarn = evaluateWorldSchedule(schedule, utc("2026-01-05T16:55:00Z"))
    expect(atWarn.isOpen).toBe(true)
    expect(atWarn.inClosingWarning).toBe(true)
    expect(atWarn.minutesUntilClose).toBe(5)
    expect(atWarn.summary).toContain("5m")

    // 30 seconds left -> still open, rounds up to 1m
    const lastHalfMin = evaluateWorldSchedule(schedule, utc("2026-01-05T16:59:30Z"))
    expect(lastHalfMin.isOpen).toBe(true)
    expect(lastHalfMin.inClosingWarning).toBe(true)
    expect(lastHalfMin.minutesUntilClose).toBe(1)

    // Exact closing boundary -> closed, next open is next Monday
    const atClose = evaluateWorldSchedule(schedule, utc("2026-01-05T17:00:00Z"))
    expect(atClose.isOpen).toBe(false)
    expect(atClose.inClosingWarning).toBe(false)
    expect(atClose.minutesUntilClose).toBeNull()
    expect(atClose.nextOpenAtMs).toBe(utc("2026-01-12T15:00:00Z"))

    // warningLeadMinutes = 0 disables warning
    const noWarn = evaluateWorldSchedule({ ...schedule, warningLeadMinutes: 0 }, utc("2026-01-05T16:59:00Z"))
    expect(noWarn.isOpen).toBe(true)
    expect(noWarn.inClosingWarning).toBe(false)

    // Empty windows
    const empty = evaluateWorldSchedule({ timezone: "UTC", windows: [] }, utc("2026-01-05T15:30:00Z"))
    expect(empty.isOpen).toBe(false)
    expect(empty.nextOpenAtMs).toBeNull()
  })

  it("merges adjacent midnight-spanning windows seamlessly without false closing warnings", () => {
    // 2026-01-09 is Friday (5), 2026-01-10 is Saturday (6)
    const schedule: WorldSchedule = {
      timezone: "UTC",
      windows: [
        { dayOfWeek: 5, startMinute: 22 * 60, endMinute: 24 * 60 },
        { dayOfWeek: 6, startMinute: 0, endMinute: 2 * 60 }
      ],
      warningLeadMinutes: 10
    }

    const at2355 = evaluateWorldSchedule(schedule, utc("2026-01-09T23:55:00Z"))
    expect(at2355.isOpen).toBe(true)
    expect(at2355.inClosingWarning).toBe(false)
    expect(at2355.minutesUntilClose).toBe(125)

    const at0155 = evaluateWorldSchedule(schedule, utc("2026-01-10T01:55:00Z"))
    expect(at0155.isOpen).toBe(true)
    expect(at0155.inClosingWarning).toBe(true)
    expect(at0155.minutesUntilClose).toBe(5)
  })

  it("handles non-UTC timezones and DST spring-forward / fall-back transitions accurately", () => {
    const chicagoAfterSchool: WorldSchedule = {
      timezone: "America/Chicago",
      windows: [{ dayOfWeek: 1, startMinute: 15 * 60, endMinute: 17 * 60 }], // Mon 15:00-17:00 local
      warningLeadMinutes: 5
    }

    // Winter CST (UTC-6): Monday 2026-01-05 15:00 CST = 21:00Z
    expect(evaluateWorldSchedule(chicagoAfterSchool, utc("2026-01-05T20:59:00Z")).isOpen).toBe(false)
    expect(evaluateWorldSchedule(chicagoAfterSchool, utc("2026-01-05T21:00:00Z")).isOpen).toBe(true)
    expect(evaluateWorldSchedule(chicagoAfterSchool, utc("2026-01-05T22:55:00Z")).inClosingWarning).toBe(true)
    expect(evaluateWorldSchedule(chicagoAfterSchool, utc("2026-01-05T23:00:00Z")).isOpen).toBe(false)

    // Summer CDT (UTC-5): Monday 2026-07-06 15:00 CDT = 20:00Z
    expect(evaluateWorldSchedule(chicagoAfterSchool, utc("2026-07-06T19:59:00Z")).isOpen).toBe(false)
    expect(evaluateWorldSchedule(chicagoAfterSchool, utc("2026-07-06T20:00:00Z")).isOpen).toBe(true)
    expect(evaluateWorldSchedule(chicagoAfterSchool, utc("2026-07-06T22:00:00Z")).isOpen).toBe(false)

    // Asia/Tokyo (UTC+9): Monday 02:00-04:00 JST = Sunday 17:00-19:00 UTC
    const tokyoSchedule: WorldSchedule = {
      timezone: "Asia/Tokyo",
      windows: [{ dayOfWeek: 1, startMinute: 120, endMinute: 240 }],
      warningLeadMinutes: 5
    }
    expect(evaluateWorldSchedule(tokyoSchedule, utc("2026-01-04T16:59:00Z")).isOpen).toBe(false)
    expect(evaluateWorldSchedule(tokyoSchedule, utc("2026-01-04T17:00:00Z")).isOpen).toBe(true)
    expect(evaluateWorldSchedule(tokyoSchedule, utc("2026-01-04T19:00:00Z")).isOpen).toBe(false)

    // DST Spring-Forward in America/Chicago: Sunday 2026-03-08 02:00 CST jumps to 03:00 CDT (08:00Z)
    const springSchedule: WorldSchedule = {
      timezone: "America/Chicago",
      windows: [{ dayOfWeek: 0, startMinute: 90, endMinute: 240 }], // Sun 01:30-04:00 local -> 07:30Z-09:00Z (90m real)
      warningLeadMinutes: 5
    }
    const springOpen = evaluateWorldSchedule(springSchedule, utc("2026-03-08T07:30:00Z"))
    expect(springOpen.isOpen).toBe(true)
    expect(springOpen.minutesUntilClose).toBe(90)
    expect(evaluateWorldSchedule(springSchedule, utc("2026-03-08T08:55:00Z")).inClosingWarning).toBe(true)
    expect(evaluateWorldSchedule(springSchedule, utc("2026-03-08T09:00:00Z")).isOpen).toBe(false)

    // Window starting inside the skipped spring-forward hour (02:30-04:00) resolves cleanly to 03:00 CDT (08:00Z)
    const skippedStart: WorldSchedule = {
      timezone: "America/Chicago",
      windows: [{ dayOfWeek: 0, startMinute: 150, endMinute: 240 }],
      warningLeadMinutes: 5
    }
    expect(evaluateWorldSchedule(skippedStart, utc("2026-03-08T07:59:00Z")).nextOpenAtMs).toBe(
      utc("2026-03-08T08:00:00Z")
    )
    expect(evaluateWorldSchedule(skippedStart, utc("2026-03-08T08:00:00Z")).isOpen).toBe(true)

    // DST Fall-Back in America/Chicago: Sunday 2026-11-01 01:00-02:00 repeats (06:00Z-08:00Z = 120m real)
    const fallBackSchedule: WorldSchedule = {
      timezone: "America/Chicago",
      windows: [{ dayOfWeek: 0, startMinute: 60, endMinute: 120 }], // Sun 01:00-02:00
      warningLeadMinutes: 5
    }
    const fallOpen = evaluateWorldSchedule(fallBackSchedule, utc("2026-11-01T06:00:00Z"))
    expect(fallOpen.isOpen).toBe(true)
    expect(fallOpen.minutesUntilClose).toBe(120)
    expect(evaluateWorldSchedule(fallBackSchedule, utc("2026-11-01T07:30:00Z")).isOpen).toBe(true)
    expect(evaluateWorldSchedule(fallBackSchedule, utc("2026-11-01T07:55:00Z")).inClosingWarning).toBe(true)
    expect(evaluateWorldSchedule(fallBackSchedule, utc("2026-11-01T08:00:00Z")).isOpen).toBe(false)
  })

  it("enforces SetWorldSchedule permissions, non-owner blocking outside hours, owner/co-owner override, and automated close", () => {
    const openMs = utc("2026-01-05T15:30:00Z") // Mon 15:30 UTC
    const closedMs = utc("2026-01-05T14:00:00Z") // Mon 14:00 UTC

    let state = createWorldState({
      worldId: "w-sched-1",
      name: "Scheduled Outpost",
      seed: "MARS-42",
      ownerActorId: "owner_1",
      ownerName: "Owner",
      inviteCode: "SCHED1",
      nowMs: closedMs
    })

    // Add a guest builder and a co-owner while world is open
    state = joinOrResumePlayer(state, "co_1", "CoOwner", "pub:co_1", closedMs).state
    state = applyWorldCommand(state, {
      kind: "SetRole",
      commandId: "role_1",
      actorId: "owner_1",
      actorName: "Owner",
      wallTimeMs: closedMs,
      targetActorId: "co_1",
      role: "co_owner"
    }).state

    const schedule: WorldSchedule = {
      timezone: "UTC",
      windows: [{ dayOfWeek: 1, startMinute: 900, endMinute: 1020 }], // Mon 15:00-17:00 UTC
      warningLeadMinutes: 5
    }

    // Non-owner cannot update schedule
    const guestDenied = applyWorldCommand(state, {
      kind: "SetWorldSchedule",
      commandId: "sched_denied",
      actorId: "guest_1",
      actorName: "Guest",
      wallTimeMs: closedMs,
      schedule,
      activateScheduledAccess: true
    })
    expect(guestDenied.ok).toBe(false)

    // Owner configures schedule and activates scheduled access
    const schedApplied = applyWorldCommand(state, {
      kind: "SetWorldSchedule",
      commandId: "sched_ok",
      actorId: "owner_1",
      actorName: "Owner",
      wallTimeMs: closedMs,
      schedule,
      activateScheduledAccess: true
    })
    expect(schedApplied.ok).toBe(true)
    expect(schedApplied.auditEntry?.action).toBe("SetWorldSchedule")
    state = schedApplied.state
    expect(state.manifest.accessState).toBe("scheduled")
    expect(state.manifest.schedule?.warningLeadMinutes).toBe(5)

    // Snapshot roundtrip preserves schedule
    const roundtripped = fromWorldSnapshot(JSON.parse(JSON.stringify(toWorldSnapshot(state))))
    expect(roundtripped.manifest.schedule).toEqual(state.manifest.schedule)

    // isWorldOpenAt checks
    expect(isWorldOpenAt(state.manifest, closedMs)).toBe(false)
    expect(isWorldOpenAt(state.manifest, openMs)).toBe(true)
    expect(isWorldOpenAt({ accessState: "open" }, closedMs)).toBe(true)
    expect(isWorldOpenAt({ accessState: "locked" }, openMs)).toBe(false)
    expect(isWorldOpenAt({ accessState: "scheduled" }, openMs)).toBe(false)

    // Outside open hours: non-owner join & build commands are rejected with next-open timestamp
    const guestJoinClosed = joinOrResumePlayer(state, "guest_1", "Guest", "pub:guest_1", closedMs)
    expect(guestJoinClosed.ok).toBe(false)
    expect(guestJoinClosed.reason).toContain("2026-01-05T15:00:00.000Z")

    const guestBuildClosed = applyWorldCommand(state, {
      kind: "PlacePiece",
      commandId: "g_closed_build",
      actorId: "guest_1",
      actorName: "Guest",
      wallTimeMs: closedMs,
      pieceId: "p_denied",
      pieceKind: "hab_wall",
      x: 2,
      z: 2
    })
    expect(guestBuildClosed.ok).toBe(false)
    expect(guestBuildClosed.reason).toContain("2026-01-05T15:00:00.000Z")

    // Outside open hours: owner & co-owner retain full join + command access
    expect(joinOrResumePlayer(state, "owner_1", "Owner", "pub:owner_1", closedMs).ok).toBe(true)
    expect(joinOrResumePlayer(state, "co_1", "CoOwner", "pub:co_1", closedMs).ok).toBe(true)
    const coBuildClosed = applyWorldCommand(state, {
      kind: "PlacePiece",
      commandId: "co_closed_build",
      actorId: "co_1",
      actorName: "CoOwner",
      wallTimeMs: closedMs,
      pieceId: "p_co_ok",
      pieceKind: "solar_panel",
      x: 4,
      z: 2
    })
    expect(coBuildClosed.ok).toBe(true)
    state = coBuildClosed.state

    // Inside open hours: non-owner can join and build
    const guestJoinOpen = joinOrResumePlayer(state, "guest_1", "Guest", "pub:guest_1", openMs)
    expect(guestJoinOpen.ok).toBe(true)
    state = guestJoinOpen.state

    const guestBuildOpen = applyWorldCommand(state, {
      kind: "PlacePiece",
      commandId: "g_open_build",
      actorId: "guest_1",
      actorName: "Guest",
      wallTimeMs: openMs,
      pieceId: "p_guest_ok",
      pieceKind: "hab_wall",
      x: -3,
      z: 2
    })
    expect(guestBuildOpen.ok).toBe(true)
    state = guestBuildOpen.state

    // Automated close disconnects guest, retains owner & co-owner, records audit entry
    const closedResult = enforceScheduledWorldClose(
      state,
      utc("2026-01-05T17:00:00Z"),
      "Scheduled window ended"
    )
    expect(closedResult.kickedActors).toEqual(["guest_1"])
    expect(closedResult.auditEntry?.actorId).toBe("system:schedule")
    expect(closedResult.state.players["guest_1"]?.connected).toBe(false)
    expect(closedResult.state.players["owner_1"]?.connected).toBe(true)
    expect(closedResult.state.players["co_1"]?.connected).toBe(true)
  })
})
