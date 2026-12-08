/**
 * Pure, deterministic IANA timezone-aware open-hours schedule evaluation and
 * automated lock enforcement helpers for OpenAgents GameBuilder Worlds.
 */

import { Schema } from "effect"
import type { AuditEntry, PlayerState, Role } from "./schema.ts"
import type { CommandOutcome, WorldSimState } from "./rules.ts"

export const DEFAULT_WARNING_LEAD_MINUTES = 5

export const DAY_LABELS: readonly [string, string, string, string, string, string, string] = [
  "Sun",
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat"
]

const WEEKDAY_TO_INDEX: Readonly<Record<string, number>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6
}

const partsFormatterCache = new Map<string, Intl.DateTimeFormat>()
const timeFormatterCache = new Map<string, Intl.DateTimeFormat>()
const dateTimeFormatterCache = new Map<string, Intl.DateTimeFormat>()

export const isValidIanaTimeZone = (tz: string): boolean => {
  if (!tz || typeof tz !== "string" || tz.trim() !== tz) return false
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz })
    return true
  } catch {
    return false
  }
}

const getPartsFormatter = (timeZone: string): Intl.DateTimeFormat => {
  let fmt = partsFormatterCache.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    })
    partsFormatterCache.set(timeZone, fmt)
  }
  return fmt
}

const getTimeFormatter = (timeZone: string): Intl.DateTimeFormat => {
  let fmt = timeFormatterCache.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    })
    timeFormatterCache.set(timeZone, fmt)
  }
  return fmt
}

const getDateTimeFormatter = (timeZone: string): Intl.DateTimeFormat => {
  let fmt = dateTimeFormatterCache.get(timeZone)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    })
    dateTimeFormatterCache.set(timeZone, fmt)
  }
  return fmt
}

export const OpenWindowSchema = Schema.Struct({
  dayOfWeek: Schema.Number.check(
    Schema.makeFilter((n: number) => Number.isInteger(n) && n >= 0 && n <= 6, {
      description: "Day of week integer 0 (Sunday) through 6 (Saturday)"
    })
  ),
  startMinute: Schema.Number.check(
    Schema.makeFilter((n: number) => Number.isInteger(n) && n >= 0 && n <= 1439, {
      description: "Start minute of day (0-1439)"
    })
  ),
  endMinute: Schema.Number.check(
    Schema.makeFilter((n: number) => Number.isInteger(n) && n >= 1 && n <= 1440, {
      description: "End minute of day (1-1440)"
    })
  )
}).check(
  Schema.makeFilter((w) => w.startMinute < w.endMinute, {
    description: "OpenWindow startMinute must be strictly less than endMinute"
  })
)
export type OpenWindow = typeof OpenWindowSchema.Type

export const WorldScheduleSchema = Schema.Struct({
  timezone: Schema.String.check(
    Schema.makeFilter((tz: string) => isValidIanaTimeZone(tz), {
      description: "Valid IANA timezone string (e.g. UTC or America/Chicago)"
    })
  ),
  windows: Schema.Array(OpenWindowSchema),
  warningLeadMinutes: Schema.optional(
    Schema.Number.check(
      Schema.makeFilter((n: number) => Number.isFinite(n) && n >= 0 && n <= 120, {
        description: "Closing warning lead time in minutes (0-120)"
      })
    )
  )
})
export type WorldSchedule = typeof WorldScheduleSchema.Type

export interface ScheduleEvaluation {
  readonly isOpen: boolean
  readonly inClosingWarning: boolean
  readonly minutesUntilClose: number | null
  readonly nextOpenAtMs: number | null
  readonly summary: string
}

interface LocalDateTimeParts {
  readonly year: number
  readonly month: number
  readonly day: number
  readonly dayOfWeek: number
  readonly hour: number
  readonly minute: number
  readonly second: number
}

const getLocalParts = (ms: number, timeZone: string): LocalDateTimeParts => {
  const parts = getPartsFormatter(timeZone).formatToParts(new Date(ms))
  let year = 1970
  let month = 1
  let day = 1
  let hour = 0
  let minute = 0
  let second = 0
  let weekday = "Thu"
  for (const p of parts) {
    if (p.type === "year") year = Number(p.value)
    else if (p.type === "month") month = Number(p.value)
    else if (p.type === "day") day = Number(p.value)
    else if (p.type === "hour") hour = Number(p.value) === 24 ? 0 : Number(p.value)
    else if (p.type === "minute") minute = Number(p.value)
    else if (p.type === "second") second = Number(p.value)
    else if (p.type === "weekday") weekday = p.value
  }
  return {
    year,
    month,
    day,
    dayOfWeek: WEEKDAY_TO_INDEX[weekday] ?? 0,
    hour,
    minute,
    second
  }
}

const localPartsToPseudoUtcMs = (parts: LocalDateTimeParts): number =>
  Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second, 0)

/**
 * Resolve a local wall-clock date + minuteOfDay (0..1440) in `timeZone` to exact
 * UTC epoch milliseconds, handling DST fall-back (first occurrence) and DST
 * spring-forward gaps (earliest instant at or after the skipped wall time).
 */
export const resolveLocalMinuteToUtcMs = (
  year: number,
  month: number,
  day: number,
  minuteOfDay: number,
  timeZone: string
): number => {
  const targetPseudoUtc = Date.UTC(year, month - 1, day, 0, minuteOfDay, 0, 0)

  const offsetAt = (utcMs: number): number =>
    localPartsToPseudoUtcMs(getLocalParts(utcMs, timeZone)) - utcMs

  const t1 = targetPseudoUtc - offsetAt(targetPseudoUtc)
  const t2 = targetPseudoUtc - offsetAt(t1)

  if (localPartsToPseudoUtcMs(getLocalParts(t2, timeZone)) === targetPseudoUtc) {
    // Handle fall-back ambiguity deterministically by picking the earlier occurrence if identical wall time.
    const earlier = t2 - 3_600_000
    if (localPartsToPseudoUtcMs(getLocalParts(earlier, timeZone)) === targetPseudoUtc) {
      return earlier
    }
    return t2
  }

  // Spring-forward nonexistent wall time: binary search 1-minute steps to find
  // the earliest UTC instant where local wall clock >= targetPseudoUtc.
  let lo = Math.min(t1, t2) - 3_600_000
  let hi = Math.max(t1, t2) + 3_600_000
  lo = Math.floor(lo / 60_000) * 60_000
  hi = Math.ceil(hi / 60_000) * 60_000
  while (lo < hi) {
    const mid = lo + Math.floor((hi - lo) / 120_000) * 60_000
    if (localPartsToPseudoUtcMs(getLocalParts(mid, timeZone)) >= targetPseudoUtc) {
      hi = mid
    } else {
      lo = mid + 60_000
    }
  }
  return lo
}

interface UtcInterval {
  readonly startMs: number
  readonly endMs: number
}

const buildMergedIntervalsAround = (
  schedule: WorldSchedule,
  nowMs: number
): ReadonlyArray<UtcInterval> => {
  if (schedule.windows.length === 0) return []
  const tz = isValidIanaTimeZone(schedule.timezone) ? schedule.timezone : "UTC"
  const nowLocal = getLocalParts(nowMs, tz)
  const raw: Array<UtcInterval> = []

  // Cover yesterday through +8 days so active midnight-spanning windows and
  // next-week recurring openings are always captured cleanly.
  for (let dayOffset = -1; dayOffset <= 8; dayOffset += 1) {
    const cal = new Date(Date.UTC(nowLocal.year, nowLocal.month - 1, nowLocal.day + dayOffset, 12, 0, 0))
    const y = cal.getUTCFullYear()
    const m = cal.getUTCMonth() + 1
    const d = cal.getUTCDate()
    const dow = cal.getUTCDay()
    for (const w of schedule.windows) {
      if (w.dayOfWeek !== dow) continue
      if (w.startMinute >= w.endMinute) continue
      const startMs = resolveLocalMinuteToUtcMs(y, m, d, w.startMinute, tz)
      const endMs = resolveLocalMinuteToUtcMs(y, m, d, w.endMinute, tz)
      if (endMs > startMs) {
        raw.push({ startMs, endMs })
      }
    }
  }

  if (raw.length === 0) return []
  raw.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs)

  const merged: Array<UtcInterval> = [raw[0]!]
  for (let i = 1; i < raw.length; i += 1) {
    const next = raw[i]!
    const prev = merged[merged.length - 1]!
    if (next.startMs <= prev.endMs) {
      merged[merged.length - 1] = {
        startMs: prev.startMs,
        endMs: Math.max(prev.endMs, next.endMs)
      }
    } else {
      merged.push(next)
    }
  }
  return merged
}

export const normalizeWorldSchedule = (schedule: WorldSchedule): WorldSchedule => ({
  timezone: schedule.timezone,
  windows: schedule.windows.map((w) => ({
    dayOfWeek: w.dayOfWeek,
    startMinute: w.startMinute,
    endMinute: w.endMinute
  })),
  warningLeadMinutes: schedule.warningLeadMinutes ?? DEFAULT_WARNING_LEAD_MINUTES
})

export const formatTimeInZone = (ms: number, timeZone: string): string => {
  const tz = isValidIanaTimeZone(timeZone) ? timeZone : "UTC"
  return getTimeFormatter(tz).format(new Date(ms))
}

export const formatDateTimeInZone = (ms: number, timeZone: string): string => {
  const tz = isValidIanaTimeZone(timeZone) ? timeZone : "UTC"
  return getDateTimeFormatter(tz).format(new Date(ms))
}

export const formatMinuteOfDay = (minute: number): string => {
  const clamped = Math.max(0, Math.min(1440, Math.floor(minute)))
  if (clamped === 1440) return "24:00"
  const h = Math.floor(clamped / 60)
  const m = clamped % 60
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`
}

export const parseTimeToMinute = (hhmm: string): number | null => {
  const match = /^(\d{1,2}):(\d{2})$/.exec(hhmm.trim())
  if (!match) return null
  const h = Number(match[1])
  const m = Number(match[2])
  if (h === 24 && m === 0) return 1440
  if (h < 0 || h > 23 || m < 0 || m > 59) return null
  return h * 60 + m
}

export const evaluateWorldSchedule = (
  schedule: WorldSchedule,
  nowMs: number
): ScheduleEvaluation => {
  const tz = isValidIanaTimeZone(schedule.timezone) ? schedule.timezone : "UTC"
  const leadMinutes = Math.max(0, schedule.warningLeadMinutes ?? DEFAULT_WARNING_LEAD_MINUTES)
  const intervals = buildMergedIntervalsAround(schedule, nowMs)

  if (intervals.length === 0) {
    return {
      isOpen: false,
      inClosingWarning: false,
      minutesUntilClose: null,
      nextOpenAtMs: null,
      summary: "Closed, no hours set"
    }
  }

  let active: UtcInterval | null = null
  let nextOpenAtMs: number | null = null

  for (const iv of intervals) {
    if (iv.startMs <= nowMs && nowMs < iv.endMs) {
      active = iv
    } else if (iv.startMs > nowMs && nextOpenAtMs === null) {
      nextOpenAtMs = iv.startMs
    }
  }

  if (active) {
    const remainingMs = active.endMs - nowMs
    const minutesUntilClose = Math.max(1, Math.ceil(remainingMs / 60_000))
    const inClosingWarning = leadMinutes > 0 && remainingMs <= leadMinutes * 60_000
    const summary = inClosingWarning
      ? `Closing in ${minutesUntilClose}m`
      : `Open until ${formatTimeInZone(active.endMs, tz)}`
    return {
      isOpen: true,
      inClosingWarning,
      minutesUntilClose,
      nextOpenAtMs,
      summary
    }
  }

  const summary =
    nextOpenAtMs !== null
      ? `Opens ${formatDateTimeInZone(nextOpenAtMs, tz)}`
      : "Closed, no hours set"

  return {
    isOpen: false,
    inClosingWarning: false,
    minutesUntilClose: null,
    nextOpenAtMs,
    summary
  }
}

export interface ScheduleManifestLike {
  readonly accessState: "open" | "locked" | "scheduled"
  readonly schedule?: WorldSchedule | undefined
}

export const isWorldOpenAt = (manifest: ScheduleManifestLike, nowMs: number): boolean => {
  if (manifest.accessState === "open") return true
  if (manifest.accessState === "locked") return false
  if (!manifest.schedule) return false
  return evaluateWorldSchedule(manifest.schedule, nowMs).isOpen
}

export const formatScheduleClosedReason = (
  manifest: ScheduleManifestLike,
  nowMs: number
): string => {
  if (!manifest.schedule) {
    return "World is closed outside scheduled hours."
  }
  const evaluation = evaluateWorldSchedule(manifest.schedule, nowMs)
  if (evaluation.nextOpenAtMs !== null) {
    const localLabel = formatDateTimeInZone(evaluation.nextOpenAtMs, manifest.schedule.timezone)
    const iso = new Date(evaluation.nextOpenAtMs).toISOString()
    return `World is closed outside scheduled hours. Next open: ${localLabel} (${iso}).`
  }
  return "World is closed. No scheduled open hours are configured."
}

export const DEFAULT_WORLD_SCHEDULE: WorldSchedule = {
  timezone: "UTC",
  windows: [
    { dayOfWeek: 1, startMinute: 900, endMinute: 1080 },
    { dayOfWeek: 2, startMinute: 900, endMinute: 1080 },
    { dayOfWeek: 3, startMinute: 900, endMinute: 1080 },
    { dayOfWeek: 4, startMinute: 900, endMinute: 1080 },
    { dayOfWeek: 5, startMinute: 900, endMinute: 1080 }
  ],
  warningLeadMinutes: DEFAULT_WARNING_LEAD_MINUTES
}

const isScheduleAdmin = (role: Role | undefined): boolean => role === "owner" || role === "co_owner"

const resolveMemberRole = (state: WorldSimState, actorId: string): Role =>
  actorId === state.manifest.ownerActorId ? "owner" : (state.members[actorId]?.role ?? "builder")

export const applySetWorldScheduleCommand = (
  state: WorldSimState,
  role: Role,
  cmd: {
    readonly actorId: string
    readonly actorName: string
    readonly wallTimeMs: number
    readonly schedule: WorldSchedule
    readonly activateScheduledAccess?: boolean | undefined
  }
): CommandOutcome => {
  if (!isScheduleAdmin(role)) {
    return {
      state,
      ok: false,
      reason: "Only Owner or Co-Owner can update world open hours.",
      audioCue: "protected_buzz"
    }
  }
  const nextSchedule = normalizeWorldSchedule(cmd.schedule)
  const nextAccessState = cmd.activateScheduledAccess ? "scheduled" : state.manifest.accessState
  const entry: AuditEntry = {
    seq: state.nextAuditSeq,
    wallTimeMs: cmd.wallTimeMs,
    tick: state.tick,
    actorId: cmd.actorId,
    actorName: cmd.actorName,
    action: "SetWorldSchedule",
    targetId: state.manifest.worldId,
    x: 0,
    y: 0,
    z: 0,
    summary: `${cmd.actorName} updated open hours (${nextSchedule.timezone}, ${nextSchedule.windows.length} windows)`,
    beforeJson: JSON.stringify({ accessState: state.manifest.accessState, schedule: state.manifest.schedule ?? null }),
    afterJson: JSON.stringify({ accessState: nextAccessState, schedule: nextSchedule }),
    undone: false
  }
  return {
    ok: true,
    audioCue: "unlock_chime",
    auditEntry: entry,
    state: {
      ...state,
      manifest: {
        ...state.manifest,
        accessState: nextAccessState,
        schedule: nextSchedule,
        worldRev: state.manifest.worldRev + 1,
        updatedAtMs: cmd.wallTimeMs
      },
      auditLog: [...state.auditLog.slice(-499), entry],
      nextAuditSeq: state.nextAuditSeq + 1
    }
  }
}

export const enforceScheduledWorldClose = (
  state: WorldSimState,
  nowMs: number,
  reason: string
): {
  readonly state: WorldSimState
  readonly kickedActors: ReadonlyArray<string>
  readonly auditEntry?: AuditEntry | undefined
} => {
  const kicked: Array<string> = []
  const nextPlayers: Record<string, PlayerState> = { ...state.players }
  for (const [pid, p] of Object.entries(nextPlayers)) {
    if (!isScheduleAdmin(resolveMemberRole(state, pid)) && (p.connected || p.inReconnectHold)) {
      kicked.push(pid)
      nextPlayers[pid] = { ...p, connected: false, inReconnectHold: false }
    }
  }
  if (kicked.length === 0) return { state, kickedActors: [] }
  const entry: AuditEntry = {
    seq: state.nextAuditSeq,
    wallTimeMs: nowMs,
    tick: state.tick,
    actorId: "system:schedule",
    actorName: "Schedule",
    action: "SetAccessState",
    targetId: state.manifest.worldId,
    x: 0,
    y: 0,
    z: 0,
    summary: `Scheduled hours ended; disconnected ${kicked.length} guest${kicked.length === 1 ? "" : "s"}`,
    beforeJson: JSON.stringify({ accessState: state.manifest.accessState, isOpen: true }),
    afterJson: JSON.stringify({ accessState: state.manifest.accessState, isOpen: false, kicked, reason }),
    undone: false
  }
  return {
    kickedActors: kicked,
    auditEntry: entry,
    state: {
      ...state,
      manifest: { ...state.manifest, worldRev: state.manifest.worldRev + 1, updatedAtMs: nowMs },
      players: nextPlayers,
      auditLog: [...state.auditLog.slice(-499), entry],
      nextAuditSeq: state.nextAuditSeq + 1
    }
  }
}
