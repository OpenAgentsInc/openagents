/**
 * Layer 2 — Local 5-Field Cron Scheduler, Durable Workspace Schedules, Multi-Session
 * `O_EXCL` Lease Locking, and Startup Missed-Task Detection (#14769).
 *
 * Supports:
 * - Standard 5-field cron expressions (`minute hour dayOfMonth month dayOfWeek`) with
 *   ranges, lists, steps, named months/weekdays, and macro aliases (`@hourly`, `@daily`, etc.).
 * - Deterministic per-job jitter up to `maxJitterMs` (SHA-256 keyed on `jobId`).
 * - Both session-scoped in-memory schedules and durable workspace schedules persisted
 *   atomically to `.openagents/scheduled_tasks.json` (overridable for tests).
 * - Multi-session `O_EXCL` fire-slot lease locking (`acquireCronLease`) guaranteeing
 *   two terminals in the same repository never double-fire the same scheduled task slot.
 * - Missed-task detection and surfacing on startup.
 */
import { spawn } from "node:child_process"
import crypto from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import {
  captureProcessIdentity,
  killVerifiedProcessGroup
} from "@openagentsinc/shared/node/processIdentity.ts"
import { isProcessAlive } from "./taskRuntime.ts"
import { withFileLockSync } from "./trust.ts"

export type ScheduledTaskScope = "session" | "durable"

export const DEFAULT_DURABLE_CRON_REL_PATH = path.join(".openagents", "scheduled_tasks.json")
export const DEFAULT_CRON_STALE_LEASE_MS = 5 * 60 * 1_000
export const DEFAULT_CRON_POLL_INTERVAL_MS = 15_000
export const DEFAULT_CRON_GATE_TIMEOUT_MS = 15_000
const MAX_GATE_AUDIT_ENTRIES = 128

const OPEN_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0
const MAX_CRON_SCAN_MINUTES = 4 * 366 * 24 * 60 // 4 years (covers leap day Feb 29)
const MAX_MISSED_SLOTS_COUNTED = 100

const CRON_MACROS: Readonly<Record<string, string>> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *"
}

const MONTH_NAMES: Readonly<Record<string, number>> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12
}

const WEEKDAY_NAMES: Readonly<Record<string, number>> = {
  sun: 0,
  mon: 1,
  tue: 2,
  wed: 3,
  thu: 4,
  fri: 5,
  sat: 6
}

export interface ParsedCronField {
  readonly wildcard: boolean
  readonly values: ReadonlySet<number>
}

export interface ParsedCronExpression {
  readonly raw: string
  readonly normalized: string
  readonly minute: ParsedCronField
  readonly hour: ParsedCronField
  readonly dayOfMonth: ParsedCronField
  readonly month: ParsedCronField
  readonly dayOfWeek: ParsedCronField
}

export type ScheduledTaskApprovalStatus = "not_required" | "approved" | "pending_approval"

export interface ScheduledCronTask {
  readonly id: string
  readonly expression: string
  readonly prompt: string
  readonly label?: string | undefined
  readonly gateCommand?: string | undefined
  readonly gateCommandSha256?: string | undefined
  readonly gateApprovalStatus?: ScheduledTaskApprovalStatus | undefined
  readonly gateTimeoutMs?: number | undefined
  readonly lastGateOutcome?: CronGateAuditEntry["outcome"] | undefined
  readonly lastGateSummary?: string | undefined
  readonly scope: ScheduledTaskScope
  readonly enabled: boolean
  readonly createdAtMs: number
  readonly lastFiredAtMs?: number | undefined
  readonly lastScheduledSlotMs?: number | undefined
  readonly nextSlotMs: number
  readonly nextFireAtMs: number
  readonly maxJitterMs: number
}

export interface CreateCronTaskInput {
  readonly expression: string
  readonly prompt: string
  readonly scope?: ScheduledTaskScope | undefined
  readonly label?: string | undefined
  readonly gateCommand?: string | undefined
  readonly gateCommandSha256?: string | undefined
  readonly approveGateCommand?: boolean | undefined
  readonly gateTimeoutMs?: number | undefined
  readonly maxJitterMs?: number | undefined
  readonly id?: string | undefined
  readonly enabled?: boolean | undefined
  readonly nowMs?: number | undefined
}

export interface CronGateExecutionResult {
  readonly exitCode: number | null
  readonly timedOut: boolean
  readonly outputSummary: string
}

export interface CronGateAuditEntry {
  readonly taskId: string
  readonly label?: string | undefined
  readonly slotMs: number
  readonly evaluatedAtMs: number
  readonly gateCommand: string
  readonly outcome: "passed" | "skipped_nonzero" | "skipped_timeout" | "pending_approval"
  readonly exitCode: number | null
  readonly durationMs: number
  readonly summary: string
}

export interface ScheduledTaskSummary {
  readonly id: string
  readonly expression: string
  readonly prompt: string
  readonly label?: string | undefined
  readonly scope: ScheduledTaskScope
  readonly enabled: boolean
  readonly gated: boolean
  readonly zeroTokenGated: boolean
  readonly gateCommand?: string | undefined
  readonly gateCommandSha256?: string | undefined
  readonly approvalStatus: ScheduledTaskApprovalStatus
  readonly nextFireAtMs: number
  readonly lastFiredAtMs?: number | undefined
  readonly lastGateOutcome?: CronGateAuditEntry["outcome"] | undefined
  readonly lastGateSummary?: string | undefined
}

export function computeGateCommandSha256(command: string): string {
  return crypto.createHash("sha256").update(command.trim(), "utf8").digest("hex")
}

export function isGateCommandHashValid(
  gateCommand: string | undefined,
  storedSha256: string | undefined
): boolean {
  const cmd = gateCommand?.trim()
  if (!cmd) return true
  const stored = storedSha256?.trim().toLowerCase()
  if (!stored || !/^[a-f0-9]{64}$/.test(stored)) return false
  const expected = computeGateCommandSha256(cmd)
  const a = Buffer.from(stored, "hex")
  const b = Buffer.from(expected, "hex")
  if (a.length !== b.length) return false
  return crypto.timingSafeEqual(a, b)
}

export function resolveTaskApprovalStatus(
  task: Pick<ScheduledCronTask, "gateCommand" | "gateCommandSha256">
): ScheduledTaskApprovalStatus {
  const cmd = task.gateCommand?.trim()
  if (!cmd) return "not_required"
  return isGateCommandHashValid(cmd, task.gateCommandSha256) ? "approved" : "pending_approval"
}

export function toScheduledTaskSummary(task: ScheduledCronTask): ScheduledTaskSummary {
  const hasGate = typeof task.gateCommand === "string" && task.gateCommand.trim().length > 0
  const approvalStatus = resolveTaskApprovalStatus(task)
  return {
    id: task.id,
    expression: task.expression,
    prompt: task.prompt,
    ...(task.label !== undefined ? { label: task.label } : {}),
    scope: task.scope,
    enabled: task.enabled,
    gated: hasGate,
    zeroTokenGated: hasGate,
    ...(hasGate ? { gateCommand: task.gateCommand!.trim() } : {}),
    ...(task.gateCommandSha256 !== undefined ? { gateCommandSha256: task.gateCommandSha256 } : {}),
    approvalStatus,
    nextFireAtMs: task.nextFireAtMs,
    ...(task.lastFiredAtMs !== undefined ? { lastFiredAtMs: task.lastFiredAtMs } : {}),
    ...(task.lastGateOutcome !== undefined ? { lastGateOutcome: task.lastGateOutcome } : {}),
    ...(task.lastGateSummary !== undefined ? { lastGateSummary: task.lastGateSummary } : {})
  }
}

export interface MissedCronTaskRecord {
  readonly taskId: string
  readonly expression: string
  readonly prompt: string
  readonly label?: string | undefined
  readonly firstMissedAtMs: number
  readonly lastMissedAtMs: number
  readonly missedCount: number
  readonly detectedAtMs: number
}

export interface CronFireEvent {
  readonly task: ScheduledCronTask
  readonly slotMs: number
  readonly firedAtMs: number
  readonly sessionId: string
  readonly leasePath?: string | undefined
}

export interface AcquireCronLeaseOptions {
  readonly leaseDir: string
  readonly jobId: string
  readonly slotMs: number
  readonly sessionId: string
  readonly pid?: number | undefined
  readonly nowMs?: number | undefined
  readonly staleLeaseMs?: number | undefined
  readonly isPidAlive?: ((pid: number) => boolean) | undefined
}

export type AcquireCronLeaseResult =
  | {
      readonly acquired: true
      readonly leasePath: string
      readonly token: string
      readonly markCompleted: () => void
      readonly release: () => void
    }
  | {
      readonly acquired: false
      readonly leasePath: string
      readonly holderSessionId?: string | undefined
      readonly holderPid?: number | undefined
      readonly completed?: boolean | undefined
    }

export interface PreWakeupWarmCacheCheckEvent {
  readonly sessionId: string
  readonly nowMs: number
  readonly earliestNextFireAtMs: number
  readonly gapMs: number
  readonly tasks: ReadonlyArray<ScheduledCronTask>
}

export interface CronSchedulerOptions {
  readonly cwd: string
  readonly sessionId: string
  readonly durableStorePath?: string | undefined
  readonly leaseDir?: string | undefined
  readonly defaultMaxJitterMs?: number | undefined
  readonly pollIntervalMs?: number | undefined
  readonly staleLeaseMs?: number | undefined
  readonly now?: (() => number) | undefined
  readonly isPidAlive?: ((pid: number) => boolean) | undefined
  readonly runGateCommand?:
    | ((
        command: string,
        options: { readonly cwd: string; readonly timeoutMs: number }
      ) => Promise<CronGateExecutionResult>)
    | undefined
  readonly onFire?: ((event: CronFireEvent) => void | Promise<void>) | undefined
  readonly onGateSkipped?: ((entry: CronGateAuditEntry) => void) | undefined
  readonly onPreWakeupWarmCacheCheck?:
    | ((event: PreWakeupWarmCacheCheckEvent) => unknown)
    | undefined
}

function parseFieldAtom(
  token: string,
  min: number,
  max: number,
  names?: Readonly<Record<string, number>>,
  mapSevenToZero: boolean = false
): number {
  const lower = token.trim().toLowerCase()
  if (names && Object.prototype.hasOwnProperty.call(names, lower)) {
    return names[lower]!
  }
  if (!/^\d+$/.test(lower)) {
    throw new Error(`Invalid cron token '${token}'`)
  }
  let num = Number.parseInt(lower, 10)
  if (mapSevenToZero && num === 7) {
    num = 0
  }
  if (!Number.isFinite(num) || num < min || num > max) {
    throw new Error(`Cron value '${token}' out of range [${min}, ${max}]`)
  }
  return num
}

function parseCronField(
  rawField: string,
  min: number,
  max: number,
  fieldName: string,
  names?: Readonly<Record<string, number>>,
  mapSevenToZero: boolean = false
): ParsedCronField {
  const trimmed = rawField.trim()
  if (trimmed.length === 0) {
    throw new Error(`Empty cron ${fieldName} field`)
  }
  const wildcard = trimmed === "*"
  const values = new Set<number>()
  const segments = trimmed.split(",")

  for (const segment of segments) {
    const cleanSeg = segment.trim()
    if (cleanSeg.length === 0) {
      throw new Error(`Empty list entry in cron ${fieldName} field '${rawField}'`)
    }
    const stepParts = cleanSeg.split("/")
    if (stepParts.length > 2) {
      throw new Error(`Invalid step syntax in cron ${fieldName} field '${cleanSeg}'`)
    }
    const rangePart = stepParts[0]!.trim()
    let step = 1
    if (stepParts.length === 2) {
      const stepRaw = stepParts[1]!.trim()
      if (!/^\d+$/.test(stepRaw)) {
        throw new Error(`Invalid step value '${stepRaw}' in cron ${fieldName} field`)
      }
      step = Number.parseInt(stepRaw, 10)
      if (!Number.isFinite(step) || step <= 0) {
        throw new Error(`Cron step must be positive in ${fieldName} field '${cleanSeg}'`)
      }
    }

    let rangeStart: number
    let rangeEnd: number
    if (rangePart === "*") {
      rangeStart = min
      rangeEnd = max
    } else if (rangePart.includes("-")) {
      const bounds = rangePart.split("-")
      if (bounds.length !== 2) {
        throw new Error(`Invalid range '${rangePart}' in cron ${fieldName} field`)
      }
      rangeStart = parseFieldAtom(bounds[0]!, min, max, names, mapSevenToZero)
      rangeEnd = parseFieldAtom(bounds[1]!, min, max, names, mapSevenToZero)
      if (rangeEnd < rangeStart) {
        throw new Error(
          `Descending range '${rangePart}' not allowed in cron ${fieldName} field`
        )
      }
    } else {
      const single = parseFieldAtom(rangePart, min, max, names, mapSevenToZero)
      rangeStart = single
      rangeEnd = stepParts.length === 2 ? max : single
    }

    for (let v = rangeStart; v <= rangeEnd; v += step) {
      values.add(mapSevenToZero && v === 7 ? 0 : v)
    }
  }

  if (values.size === 0) {
    throw new Error(`Cron ${fieldName} field '${rawField}' matched no values`)
  }
  return { wildcard, values }
}

/**
 * Parses a standard 5-field cron expression (`minute hour dayOfMonth month dayOfWeek`)
 * or standard `@hourly`/`@daily`/`@weekly`/`@monthly` macro alias.
 */
export function parseCronExpression(expression: string): ParsedCronExpression {
  const raw = expression.trim()
  if (raw.length === 0) {
    throw new Error("Cron expression must not be empty.")
  }
  const macroExpanded = CRON_MACROS[raw.toLowerCase()] ?? raw
  const parts = macroExpanded.split(/\s+/).filter((p) => p.length > 0)
  if (parts.length !== 5) {
    throw new Error(
      `Expected 5-field cron expression (minute hour dayOfMonth month dayOfWeek), got ${parts.length} field(s) in '${expression}'.`
    )
  }

  return {
    raw,
    normalized: parts.join(" "),
    minute: parseCronField(parts[0]!, 0, 59, "minute"),
    hour: parseCronField(parts[1]!, 0, 23, "hour"),
    dayOfMonth: parseCronField(parts[2]!, 1, 31, "dayOfMonth"),
    month: parseCronField(parts[3]!, 1, 12, "month", MONTH_NAMES),
    dayOfWeek: parseCronField(parts[4]!, 0, 6, "dayOfWeek", WEEKDAY_NAMES, true)
  }
}

export function validateCronExpression(
  expression: string
):
  | { readonly ok: true; readonly parsed: ParsedCronExpression }
  | { readonly ok: false; readonly error: string } {
  try {
    return { ok: true, parsed: parseCronExpression(expression) }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}

/**
 * Deterministic per-job jitter in `[0, maxJitterMs]` derived from SHA-256 of `jobId`.
 */
export function computeCronJitterMs(jobId: string, maxJitterMs: number): number {
  const cap = Math.max(0, Math.floor(maxJitterMs))
  if (cap === 0) return 0
  const digest = crypto.createHash("sha256").update(jobId).digest()
  const uint32 = digest.readUInt32BE(0)
  return uint32 % (cap + 1)
}

function matchesCronMinute(parsed: ParsedCronExpression, date: Date): boolean {
  const month = date.getMonth() + 1
  if (!parsed.month.values.has(month)) return false
  const dom = date.getDate()
  const dow = date.getDay()
  const domMatch = parsed.dayOfMonth.values.has(dom)
  const dowMatch = parsed.dayOfWeek.values.has(dow)

  // Standard Vixie cron semantics: if both DOM and DOW are restricted, either matching fires.
  const dayMatches =
    !parsed.dayOfMonth.wildcard && !parsed.dayOfWeek.wildcard
      ? domMatch || dowMatch
      : domMatch && dowMatch
  if (!dayMatches) return false

  if (!parsed.hour.values.has(date.getHours())) return false
  return parsed.minute.values.has(date.getMinutes())
}

/**
 * Computes the next base scheduled minute slot strictly after `afterMs`.
 */
export function nextCronSlotTime(
  expression: string | ParsedCronExpression,
  afterMs: number = Date.now()
): number {
  const parsed = typeof expression === "string" ? parseCronExpression(expression) : expression
  // Start at the next whole minute strictly greater than `afterMs`
  let cursorMs = Math.floor(afterMs / 60_000) * 60_000 + 60_000
  const cursor = new Date(cursorMs)

  for (let steps = 0; steps < MAX_CRON_SCAN_MINUTES; steps += 1) {
    const month = cursor.getMonth() + 1
    if (!parsed.month.values.has(month)) {
      cursor.setMonth(cursor.getMonth() + 1, 1)
      cursor.setHours(0, 0, 0, 0)
      continue
    }

    const dom = cursor.getDate()
    const dow = cursor.getDay()
    const domMatch = parsed.dayOfMonth.values.has(dom)
    const dowMatch = parsed.dayOfWeek.values.has(dow)
    const dayMatches =
      !parsed.dayOfMonth.wildcard && !parsed.dayOfWeek.wildcard
        ? domMatch || dowMatch
        : domMatch && dowMatch

    if (!dayMatches) {
      cursor.setDate(cursor.getDate() + 1)
      cursor.setHours(0, 0, 0, 0)
      continue
    }

    if (!parsed.hour.values.has(cursor.getHours())) {
      cursor.setHours(cursor.getHours() + 1, 0, 0, 0)
      continue
    }

    if (matchesCronMinute(parsed, cursor)) {
      return cursor.getTime()
    }

    cursorMs = cursor.getTime() + 60_000
    cursor.setTime(cursorMs)
  }

  throw new Error(`Cron expression '${parsed.raw}' has no matching fire time within 4 years.`)
}

/**
 * Computes the next fire timestamp (ms since epoch) strictly after `afterMs`,
 * optionally adding deterministic per-job jitter up to `maxJitterMs`.
 */
export function nextCronFireTime(
  expression: string | ParsedCronExpression,
  afterMs: number = Date.now(),
  options: {
    readonly jobId?: string | undefined
    readonly maxJitterMs?: number | undefined
  } = {}
): number {
  const slotMs = nextCronSlotTime(expression, afterMs)
  const jitterMs =
    options.jobId && options.maxJitterMs && options.maxJitterMs > 0
      ? computeCronJitterMs(options.jobId, options.maxJitterMs)
      : 0
  return slotMs + jitterMs
}

function sanitizeLeasePart(raw: string): string {
  const cleaned = raw.trim().replace(/[^A-Za-z0-9._-]/g, "_")
  return cleaned.length > 0 ? cleaned.slice(0, 80) : "job"
}

interface CronLeaseFilePayload {
  readonly jobId: string
  readonly slotMs: number
  readonly sessionId: string
  readonly pid: number
  readonly token: string
  readonly acquiredAt: number
  readonly completed: boolean
}

function readCronLeasePayload(leasePath: string): (Partial<CronLeaseFilePayload> & { readonly mtimeMs?: number }) {
  let mtimeMs: number | undefined
  try {
    mtimeMs = fs.statSync(leasePath).mtimeMs
  } catch {
    return {}
  }
  try {
    const raw = fs.readFileSync(leasePath, "utf8")
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return { ...(parsed as Partial<CronLeaseFilePayload>), mtimeMs }
    }
  } catch {
    // Ignore malformed payload
  }
  return { mtimeMs }
}

function createExclusiveLeaseFile(
  leasePath: string,
  payload: CronLeaseFilePayload
): boolean {
  try {
    const fd = fs.openSync(
      leasePath,
      fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | OPEN_NOFOLLOW,
      0o600
    )
    try {
      fs.writeFileSync(fd, `${JSON.stringify(payload)}\n`, "utf8")
    } finally {
      fs.closeSync(fd)
    }
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === "EEXIST") return false
    throw err
  }
}

/**
 * Multi-session `O_EXCL` fire-slot lease lock ensuring at most ONE contending terminal
 * session fires a given `(jobId, slotMs)` scheduled slot.
 *
 * Completed slot leases remain as fire receipts so lagging sibling sessions still see
 * `EEXIST` and never double-fire; only crashed/uncompleted leases with dead PIDs or age
 * exceeding `staleLeaseMs` can be reclaimed.
 */
export function acquireCronLease(options: AcquireCronLeaseOptions): AcquireCronLeaseResult {
  const nowMs = options.nowMs ?? Date.now()
  const pid = options.pid ?? process.pid
  const staleLeaseMs = Math.max(100, options.staleLeaseMs ?? DEFAULT_CRON_STALE_LEASE_MS)
  const checkPidAlive = options.isPidAlive ?? isProcessAlive

  const absLeaseDir = path.resolve(options.leaseDir)
  fs.mkdirSync(absLeaseDir, { recursive: true, mode: 0o700 })
  const fileName = `${sanitizeLeasePart(options.jobId)}_${Math.floor(options.slotMs)}.lease`
  const leasePath = path.join(absLeaseDir, fileName)
  const token = `${options.sessionId}-${pid}-${nowMs}-${crypto.randomBytes(6).toString("hex")}`

  const payload: CronLeaseFilePayload = {
    jobId: options.jobId,
    slotMs: options.slotMs,
    sessionId: options.sessionId,
    pid,
    token,
    acquiredAt: nowMs,
    completed: false
  }

  const makeHandle = (): AcquireCronLeaseResult => ({
    acquired: true,
    leasePath,
    token,
    markCompleted: () => {
      try {
        const cur = readCronLeasePayload(leasePath)
        if (cur.token !== token) return
        const donePayload: CronLeaseFilePayload = { ...payload, completed: true }
        const tmp = `${leasePath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
        fs.writeFileSync(tmp, `${JSON.stringify(donePayload)}\n`, { encoding: "utf8", mode: 0o600 })
        fs.renameSync(tmp, leasePath)
      } catch {
        // Best-effort completion marker
      }
    },
    release: () => {
      try {
        const cur = readCronLeasePayload(leasePath)
        if (cur.token === token && cur.completed !== true) {
          fs.unlinkSync(leasePath)
        }
      } catch {
        // Already removed
      }
    }
  })

  if (createExclusiveLeaseFile(leasePath, payload)) {
    return makeHandle()
  }

  const existing = readCronLeasePayload(leasePath)
  // Completed slot receipt is never stolen
  if (existing.completed === true) {
    return {
      acquired: false,
      leasePath,
      holderSessionId: existing.sessionId,
      holderPid: existing.pid,
      completed: true
    }
  }

  const ownerDead = existing.pid !== undefined && !checkPidAlive(existing.pid)
  const ageByPayload =
    existing.acquiredAt !== undefined ? nowMs - existing.acquiredAt : Number.NEGATIVE_INFINITY
  const wallNowMs = Date.now()
  const ageByMtime =
    existing.mtimeMs !== undefined ? wallNowMs - existing.mtimeMs : Number.NEGATIVE_INFINITY
  const isStale =
    existing.acquiredAt !== undefined
      ? ageByPayload >= staleLeaseMs || (options.nowMs === undefined && ageByMtime >= staleLeaseMs)
      : ageByMtime >= staleLeaseMs

  if (ownerDead || isStale) {
    try {
      fs.unlinkSync(leasePath)
    } catch {
      // Lost unlink race
    }
    if (createExclusiveLeaseFile(leasePath, payload)) {
      return makeHandle()
    }
  }

  const latest = readCronLeasePayload(leasePath)
  return {
    acquired: false,
    leasePath,
    holderSessionId: latest.sessionId ?? existing.sessionId,
    holderPid: latest.pid ?? existing.pid,
    completed: latest.completed ?? existing.completed
  }
}

interface DurableScheduledTasksFile {
  readonly schemaVersion: 1
  readonly tasks: ReadonlyArray<ScheduledCronTask>
}

function readDurableTasksFromFile(filePath: string): Array<ScheduledCronTask> {
  if (!fs.existsSync(filePath)) return []
  try {
    const raw = fs.readFileSync(filePath, "utf8")
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return []
    const rec = parsed as Record<string, unknown>
    const arr = Array.isArray(rec["tasks"]) ? rec["tasks"] : []
    const out: Array<ScheduledCronTask> = []
    for (const item of arr) {
      if (typeof item !== "object" || item === null || Array.isArray(item)) continue
      const t = item as Record<string, unknown>
      if (
        typeof t["id"] === "string" &&
        typeof t["expression"] === "string" &&
        typeof t["prompt"] === "string" &&
        typeof t["createdAtMs"] === "number" &&
        typeof t["nextFireAtMs"] === "number"
      ) {
        const maxJitterMs =
          typeof t["maxJitterMs"] === "number" && Number.isFinite(t["maxJitterMs"])
            ? Math.max(0, Math.floor(t["maxJitterMs"]))
            : 0
        const jitter = computeCronJitterMs(t["id"], maxJitterMs)
        const nextSlotMs =
          typeof t["nextSlotMs"] === "number" && Number.isFinite(t["nextSlotMs"])
            ? t["nextSlotMs"]
            : Math.max(0, t["nextFireAtMs"] - jitter)
        const gateCommand =
          typeof t["gateCommand"] === "string" && t["gateCommand"].trim().length > 0
            ? t["gateCommand"].trim()
            : undefined
        const gateCommandSha256 =
          typeof t["gateCommandSha256"] === "string" && t["gateCommandSha256"].trim().length > 0
            ? t["gateCommandSha256"].trim().toLowerCase()
            : undefined
        const gateApprovalStatus: ScheduledTaskApprovalStatus = gateCommand
          ? isGateCommandHashValid(gateCommand, gateCommandSha256)
            ? "approved"
            : "pending_approval"
          : "not_required"
        const lastGateOutcome =
          t["lastGateOutcome"] === "passed" ||
          t["lastGateOutcome"] === "skipped_nonzero" ||
          t["lastGateOutcome"] === "skipped_timeout" ||
          t["lastGateOutcome"] === "pending_approval"
            ? t["lastGateOutcome"]
            : undefined
        out.push({
          id: t["id"],
          expression: t["expression"],
          prompt: t["prompt"],
          ...(typeof t["label"] === "string" ? { label: t["label"] } : {}),
          ...(gateCommand !== undefined ? { gateCommand } : {}),
          ...(gateCommandSha256 !== undefined ? { gateCommandSha256 } : {}),
          ...(gateCommand !== undefined ? { gateApprovalStatus } : {}),
          ...(typeof t["gateTimeoutMs"] === "number" &&
          Number.isFinite(t["gateTimeoutMs"]) &&
          t["gateTimeoutMs"] > 0
            ? { gateTimeoutMs: Math.floor(t["gateTimeoutMs"]) }
            : {}),
          ...(lastGateOutcome !== undefined ? { lastGateOutcome } : {}),
          ...(typeof t["lastGateSummary"] === "string"
            ? { lastGateSummary: t["lastGateSummary"] }
            : {}),
          scope: "durable",
          enabled: t["enabled"] !== false,
          createdAtMs: t["createdAtMs"],
          ...(typeof t["lastFiredAtMs"] === "number" ? { lastFiredAtMs: t["lastFiredAtMs"] } : {}),
          ...(typeof t["lastScheduledSlotMs"] === "number"
            ? { lastScheduledSlotMs: t["lastScheduledSlotMs"] }
            : {}),
          nextSlotMs,
          nextFireAtMs: t["nextFireAtMs"],
          maxJitterMs
        })
      }
    }
    return out
  } catch {
    return []
  }
}

function writeDurableTasksAtomic(filePath: string, tasks: ReadonlyArray<ScheduledCronTask>): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const payload: DurableScheduledTasksFile = {
    schemaVersion: 1,
    tasks
  }
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
  )
  fs.writeFileSync(tmpPath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600
  })
  fs.renameSync(tmpPath, filePath)
}

export async function executeDefaultCronGateCommand(
  command: string,
  options: { readonly cwd: string; readonly timeoutMs: number }
): Promise<CronGateExecutionResult> {
  const timeoutMs = Math.max(50, Math.floor(options.timeoutMs))
  const isWin = process.platform === "win32"
  const shellBin = isWin ? "cmd.exe" : "/bin/sh"
  const shellArgs = isWin ? ["/d", "/s", "/c", command] : ["-c", command]

  return new Promise<CronGateExecutionResult>((resolve) => {
    let settled = false
    let timedOut = false
    let chunks = ""
    const appendChunk = (buf: Buffer | string): void => {
      if (chunks.length >= 4_096) return
      const str = typeof buf === "string" ? buf : buf.toString("utf8")
      chunks += str.slice(0, 4_096 - chunks.length)
    }

    const child = spawn(shellBin, shellArgs, {
      cwd: options.cwd,
      detached: !isWin,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        SSH_CONNECTION: "1",
        GIT_TERMINAL_PROMPT: "0"
      }
    })
    const identity = child.pid !== undefined ? captureProcessIdentity(child.pid) : undefined

    const finish = (exitCode: number | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const oneLine = chunks.replace(/\s+/g, " ").trim().slice(0, 200)
      resolve({
        exitCode,
        timedOut,
        outputSummary: oneLine
      })
    }

    const timer = setTimeout(() => {
      timedOut = true
      if (identity) {
        killVerifiedProcessGroup(identity, "SIGTERM")
        const killTimer = setTimeout(() => {
          killVerifiedProcessGroup(identity, "SIGKILL")
        }, 250)
        killTimer.unref?.()
      } else {
        try {
          child.kill("SIGKILL")
        } catch {
          // ignore
        }
      }
    }, timeoutMs)
    timer.unref?.()

    child.stdout?.on("data", appendChunk)
    child.stderr?.on("data", appendChunk)
    child.once("error", () => finish(127))
    child.once("close", (code) => finish(code))
  })
}

/**
 * Local cron scheduler managing both session-scoped and durable workspace tasks
 * with multi-session `O_EXCL` lease locking and startup missed-task detection.
 */
export class CronScheduler {
  readonly cwd: string
  readonly sessionId: string
  readonly durableStorePath: string
  readonly leaseDir: string
  readonly defaultMaxJitterMs: number
  private readonly pollIntervalMs: number
  private readonly staleLeaseMs: number
  private readonly now: () => number
  private readonly isPidAlive: (pid: number) => boolean
  private readonly runGateCommand: (
    command: string,
    options: { readonly cwd: string; readonly timeoutMs: number }
  ) => Promise<CronGateExecutionResult>
  private readonly onFire: ((event: CronFireEvent) => void | Promise<void>) | undefined
  private readonly onGateSkipped: ((entry: CronGateAuditEntry) => void) | undefined

  private readonly sessionTasks = new Map<string, ScheduledCronTask>()
  private readonly gateAuditLog: Array<CronGateAuditEntry> = []
  private readonly disposeHooks = new Set<() => void>()
  private preWakeupWarmCacheCheck:
    | ((event: PreWakeupWarmCacheCheckEvent) => unknown)
    | undefined
  private missedTasks: Array<MissedCronTaskRecord> = []
  private timer: ReturnType<typeof setInterval> | undefined
  private disposed = false

  constructor(options: CronSchedulerOptions) {
    this.cwd = path.resolve(options.cwd)
    this.sessionId = options.sessionId
    this.durableStorePath = options.durableStorePath
      ? path.resolve(options.durableStorePath)
      : path.join(this.cwd, DEFAULT_DURABLE_CRON_REL_PATH)
    this.leaseDir = options.leaseDir
      ? path.resolve(options.leaseDir)
      : path.join(path.dirname(this.durableStorePath), ".cron-leases")
    this.defaultMaxJitterMs = Math.max(0, Math.floor(options.defaultMaxJitterMs ?? 0))
    this.pollIntervalMs = Math.max(50, Math.floor(options.pollIntervalMs ?? DEFAULT_CRON_POLL_INTERVAL_MS))
    this.staleLeaseMs = Math.max(100, options.staleLeaseMs ?? DEFAULT_CRON_STALE_LEASE_MS)
    this.now = options.now ?? (() => Date.now())
    this.isPidAlive = options.isPidAlive ?? isProcessAlive
    this.runGateCommand = options.runGateCommand ?? executeDefaultCronGateCommand
    this.onFire = options.onFire
    this.onGateSkipped = options.onGateSkipped
    this.preWakeupWarmCacheCheck = options.onPreWakeupWarmCacheCheck

    this.checkMissedTasks(this.now())
  }

  onDispose(cleanup: () => void): () => void {
    if (this.disposed) {
      try {
        cleanup()
      } catch {
        // Ignore cleanup errors on already-disposed scheduler
      }
      return () => {}
    }
    this.disposeHooks.add(cleanup)
    return () => {
      this.disposeHooks.delete(cleanup)
    }
  }

  setPreWakeupWarmCacheCheck(
    hook: ((event: PreWakeupWarmCacheCheckEvent) => unknown) | undefined
  ): void {
    this.preWakeupWarmCacheCheck = hook
  }

  getNextWakeupTime(nowMs: number = this.now()): number | undefined {
    let earliest: number | undefined
    for (const task of this.listTasks()) {
      if (!task.enabled) continue
      if (task.nextFireAtMs < nowMs) continue
      if (earliest === undefined || task.nextFireAtMs < earliest) {
        earliest = task.nextFireAtMs
      }
    }
    return earliest
  }

  async evaluatePreWakeupWarmCache(nowMs: number = this.now()): Promise<boolean> {
    if (this.disposed || !this.preWakeupWarmCacheCheck) return false
    const tasks = this.listTasks().filter((t) => t.enabled && t.nextFireAtMs >= nowMs)
    if (tasks.length === 0) return false
    let earliest = tasks[0]!.nextFireAtMs
    for (const task of tasks) {
      if (task.nextFireAtMs < earliest) earliest = task.nextFireAtMs
    }
    await this.preWakeupWarmCacheCheck({
      sessionId: this.sessionId,
      nowMs,
      earliestNextFireAtMs: earliest,
      gapMs: Math.max(0, earliest - nowMs),
      tasks
    })
    return true
  }

  private mutateDurableTasks<T>(fn: (tasks: Array<ScheduledCronTask>) => T): T {
    const dir = path.dirname(this.durableStorePath)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const lockPath = `${this.durableStorePath}.lock`
    return withFileLockSync(lockPath, () => {
      const tasks = readDurableTasksFromFile(this.durableStorePath)
      const result = fn(tasks)
      writeDurableTasksAtomic(this.durableStorePath, tasks)
      return result
    })
  }

  createTask(input: CreateCronTaskInput): ScheduledCronTask {
    const parsed = parseCronExpression(input.expression)
    const prompt = input.prompt.trim()
    if (prompt.length === 0) {
      throw new Error("Scheduled task prompt must not be empty.")
    }
    const scope: ScheduledTaskScope = input.scope ?? "session"
    const nowMs = input.nowMs ?? this.now()
    const id = input.id?.trim() || `cron_${crypto.randomBytes(4).toString("hex")}`
    const maxJitterMs = Math.max(0, Math.floor(input.maxJitterMs ?? this.defaultMaxJitterMs))
    const gateCommand =
      typeof input.gateCommand === "string" && input.gateCommand.trim().length > 0
        ? input.gateCommand.trim()
        : undefined
    const gateCommandSha256 =
      gateCommand === undefined
        ? undefined
        : typeof input.gateCommandSha256 === "string" && input.gateCommandSha256.trim().length > 0
          ? input.gateCommandSha256.trim().toLowerCase()
          : input.approveGateCommand === false
            ? undefined
            : computeGateCommandSha256(gateCommand)
    const gateApprovalStatus: ScheduledTaskApprovalStatus = gateCommand
      ? isGateCommandHashValid(gateCommand, gateCommandSha256)
        ? "approved"
        : "pending_approval"
      : "not_required"
    const gateTimeoutMs =
      typeof input.gateTimeoutMs === "number" &&
      Number.isFinite(input.gateTimeoutMs) &&
      input.gateTimeoutMs > 0
        ? Math.floor(input.gateTimeoutMs)
        : undefined
    const nextSlotMs = nextCronSlotTime(parsed, nowMs)
    const jitterMs = computeCronJitterMs(id, maxJitterMs)
    const task: ScheduledCronTask = {
      id,
      expression: parsed.normalized,
      prompt,
      ...(input.label && input.label.trim().length > 0 ? { label: input.label.trim() } : {}),
      ...(gateCommand !== undefined ? { gateCommand } : {}),
      ...(gateCommandSha256 !== undefined ? { gateCommandSha256 } : {}),
      ...(gateCommand !== undefined ? { gateApprovalStatus } : {}),
      ...(gateTimeoutMs !== undefined ? { gateTimeoutMs } : {}),
      scope,
      enabled: input.enabled !== false,
      createdAtMs: nowMs,
      nextSlotMs,
      nextFireAtMs: nextSlotMs + jitterMs,
      maxJitterMs
    }

    if (scope === "durable") {
      this.mutateDurableTasks((tasks) => {
        const idx = tasks.findIndex((t) => t.id === task.id)
        if (idx >= 0) {
          tasks[idx] = task
        } else {
          tasks.push(task)
        }
      })
    } else {
      this.sessionTasks.set(task.id, task)
    }

    if (task.enabled && this.preWakeupWarmCacheCheck) {
      void this.evaluatePreWakeupWarmCache(nowMs)
    }

    return task
  }

  listTasks(filter?: { readonly scope?: ScheduledTaskScope | undefined }): ReadonlyArray<ScheduledCronTask> {
    const out: Array<ScheduledCronTask> = []
    if (!filter?.scope || filter.scope === "session") {
      out.push(...this.sessionTasks.values())
    }
    if (!filter?.scope || filter.scope === "durable") {
      out.push(...readDurableTasksFromFile(this.durableStorePath))
    }
    out.sort((a, b) => a.createdAtMs - b.createdAtMs || a.id.localeCompare(b.id))
    return out
  }

  listTaskSummaries(filter?: {
    readonly scope?: ScheduledTaskScope | undefined
  }): ReadonlyArray<ScheduledTaskSummary> {
    return this.listTasks(filter).map(toScheduledTaskSummary)
  }

  getTask(id: string): ScheduledCronTask | undefined {
    const clean = id.trim()
    if (clean.length === 0) return undefined
    const sessionHit = this.sessionTasks.get(clean)
    if (sessionHit) return sessionHit
    return readDurableTasksFromFile(this.durableStorePath).find((t) => t.id === clean)
  }

  setTaskEnabled(
    id: string,
    enabled: boolean
  ): {
    readonly ok: boolean
    readonly task?: ScheduledCronTask | undefined
    readonly error?: string | undefined
  } {
    const clean = id.trim()
    if (clean.length === 0) {
      return { ok: false, error: "Scheduled task ID is required." }
    }
    const inSession = this.sessionTasks.get(clean)
    if (inSession) {
      const updated: ScheduledCronTask = { ...inSession, enabled }
      this.sessionTasks.set(clean, updated)
      return { ok: true, task: updated }
    }
    if (fs.existsSync(this.durableStorePath)) {
      const updated = this.mutateDurableTasks((tasks) => {
        const idx = tasks.findIndex((t) => t.id === clean)
        if (idx < 0) return undefined
        const next: ScheduledCronTask = { ...tasks[idx]!, enabled }
        tasks[idx] = next
        return next
      })
      if (updated) return { ok: true, task: updated }
    }
    return { ok: false, error: `Scheduled task '${clean}' not found.` }
  }

  toggleTask(id: string): {
    readonly ok: boolean
    readonly task?: ScheduledCronTask | undefined
    readonly error?: string | undefined
  } {
    const existing = this.getTask(id)
    if (!existing) {
      return { ok: false, error: `Scheduled task '${id.trim()}' not found.` }
    }
    return this.setTaskEnabled(existing.id, !existing.enabled)
  }

  approveTaskGateCommand(id: string): {
    readonly ok: boolean
    readonly task?: ScheduledCronTask | undefined
    readonly error?: string | undefined
  } {
    const clean = id.trim()
    if (clean.length === 0) {
      return { ok: false, error: "Scheduled task ID is required." }
    }
    const approveOne = (task: ScheduledCronTask): ScheduledCronTask => {
      const cmd = task.gateCommand?.trim()
      if (!cmd) return { ...task, gateApprovalStatus: "not_required" }
      return {
        ...task,
        gateCommandSha256: computeGateCommandSha256(cmd),
        gateApprovalStatus: "approved",
        ...(task.lastGateOutcome === "pending_approval"
          ? { lastGateOutcome: undefined, lastGateSummary: undefined }
          : {})
      }
    }
    const inSession = this.sessionTasks.get(clean)
    if (inSession) {
      const updated = approveOne(inSession)
      this.sessionTasks.set(clean, updated)
      return { ok: true, task: updated }
    }
    if (fs.existsSync(this.durableStorePath)) {
      const updated = this.mutateDurableTasks((tasks) => {
        const idx = tasks.findIndex((t) => t.id === clean)
        if (idx < 0) return undefined
        const next = approveOne(tasks[idx]!)
        tasks[idx] = next
        return next
      })
      if (updated) return { ok: true, task: updated }
    }
    return { ok: false, error: `Scheduled task '${clean}' not found.` }
  }

  async runTaskNow(
    id: string,
    nowMs: number = this.now()
  ): Promise<{
    readonly ok: boolean
    readonly fired: boolean
    readonly task?: ScheduledCronTask | undefined
    readonly event?: CronFireEvent | undefined
    readonly skippedReason?: CronGateAuditEntry["outcome"] | undefined
    readonly error?: string | undefined
  }> {
    const task = this.getTask(id)
    if (!task) {
      return { ok: false, fired: false, error: `Scheduled task '${id.trim()}' not found.` }
    }
    const slotMs = task.nextSlotMs
    const gateOutcome = await this.evaluateTaskGateDetailed(task, slotMs, nowMs)
    const approvalStatus: ScheduledTaskApprovalStatus =
      gateOutcome.outcome === "pending_approval"
        ? "pending_approval"
        : resolveTaskApprovalStatus(task)

    let updated: ScheduledCronTask = {
      ...task,
      ...(gateOutcome.passed ? { lastFiredAtMs: nowMs } : {}),
      ...(task.gateCommand ? { gateApprovalStatus: approvalStatus } : {}),
      ...(gateOutcome.auditEntry
        ? {
            lastGateOutcome: gateOutcome.auditEntry.outcome,
            lastGateSummary: gateOutcome.auditEntry.summary
          }
        : {})
    }
    if (task.scope === "session") {
      this.sessionTasks.set(task.id, updated)
    } else if (fs.existsSync(this.durableStorePath)) {
      this.mutateDurableTasks((all) => {
        const idx = all.findIndex((t) => t.id === task.id)
        if (idx >= 0) {
          updated = {
            ...all[idx]!,
            ...(gateOutcome.passed ? { lastFiredAtMs: nowMs } : {}),
            ...(task.gateCommand ? { gateApprovalStatus: approvalStatus } : {}),
            ...(gateOutcome.auditEntry
              ? {
                  lastGateOutcome: gateOutcome.auditEntry.outcome,
                  lastGateSummary: gateOutcome.auditEntry.summary
                }
              : {})
          }
          all[idx] = updated
        }
      })
    }

    if (!gateOutcome.passed) {
      return {
        ok: true,
        fired: false,
        task: updated,
        skippedReason: gateOutcome.outcome
      }
    }

    const event: CronFireEvent = {
      task: updated,
      slotMs,
      firedAtMs: nowMs,
      sessionId: this.sessionId
    }
    if (this.onFire) {
      await this.onFire(event)
    }
    return {
      ok: true,
      fired: true,
      task: updated,
      event
    }
  }

  deleteTask(id: string): {
    readonly ok: boolean
    readonly deleted?: ScheduledCronTask | undefined
    readonly error?: string | undefined
  } {
    const clean = id.trim()
    if (clean.length === 0) {
      return { ok: false, error: "Scheduled task ID is required." }
    }
    const inSession = this.sessionTasks.get(clean)
    if (inSession) {
      this.sessionTasks.delete(clean)
      return { ok: true, deleted: inSession }
    }

    if (fs.existsSync(this.durableStorePath)) {
      const removed = this.mutateDurableTasks((tasks) => {
        const idx = tasks.findIndex((t) => t.id === clean)
        if (idx < 0) return undefined
        return tasks.splice(idx, 1)[0]
      })
      if (removed) {
        this.missedTasks = this.missedTasks.filter((m) => m.taskId !== clean)
        return { ok: true, deleted: removed }
      }
    }

    return { ok: false, error: `Scheduled task '${clean}' not found.` }
  }

  /**
   * Detects durable scheduled tasks whose fire time(s) elapsed before `nowMs` while
   * no session was running, returning a structured list for startup surfacing.
   */
  checkMissedTasks(nowMs: number = this.now()): ReadonlyArray<MissedCronTaskRecord> {
    const durableTasks = readDurableTasksFromFile(this.durableStorePath)
    const detected: Array<MissedCronTaskRecord> = []

    for (const task of durableTasks) {
      if (!task.enabled) continue
      if (task.nextFireAtMs > nowMs) continue

      const parsed = validateCronExpression(task.expression)
      if (!parsed.ok) continue

      const jitter = computeCronJitterMs(task.id, task.maxJitterMs)
      let missedCount = 1
      let lastMissedAtMs = task.nextFireAtMs
      let cursorSlot = task.nextSlotMs

      while (missedCount < MAX_MISSED_SLOTS_COUNTED) {
        const followingSlot = nextCronSlotTime(parsed.parsed, cursorSlot)
        const followingFire = followingSlot + jitter
        if (followingFire > nowMs) break
        missedCount += 1
        lastMissedAtMs = followingFire
        cursorSlot = followingSlot
      }

      detected.push({
        taskId: task.id,
        expression: task.expression,
        prompt: task.prompt,
        ...(task.label !== undefined ? { label: task.label } : {}),
        firstMissedAtMs: task.nextFireAtMs,
        lastMissedAtMs,
        missedCount,
        detectedAtMs: nowMs
      })
    }

    this.missedTasks = detected
    return [...this.missedTasks]
  }

  getMissedTasks(): ReadonlyArray<MissedCronTaskRecord> {
    return [...this.missedTasks]
  }

  getGateAuditLog(): ReadonlyArray<CronGateAuditEntry> {
    return [...this.gateAuditLog]
  }

  private recordGateAuditEntry(entry: CronGateAuditEntry, scope: ScheduledTaskScope): void {
    this.gateAuditLog.push(entry)
    if (this.gateAuditLog.length > MAX_GATE_AUDIT_ENTRIES) {
      this.gateAuditLog.splice(0, this.gateAuditLog.length - MAX_GATE_AUDIT_ENTRIES)
    }
    if (scope === "durable") {
      try {
        const dir = path.dirname(this.durableStorePath)
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
        const auditPath = path.join(dir, "cron_gate_audit.jsonl")
        fs.appendFileSync(auditPath, `${JSON.stringify(entry)}\n`, {
          encoding: "utf8",
          mode: 0o600
        })
      } catch {
        // non-fatal audit write
      }
    }
  }

  private async evaluateTaskGateDetailed(
    task: ScheduledCronTask,
    slotMs: number,
    evaluatedAtMs: number
  ): Promise<{
    readonly passed: boolean
    readonly outcome: CronGateAuditEntry["outcome"]
    readonly auditEntry?: CronGateAuditEntry | undefined
  }> {
    const gateCmd = task.gateCommand?.trim()
    if (!gateCmd) return { passed: true, outcome: "passed" }

    // Fail-closed SHA-256 verification: never execute unapproved or tampered gate commands.
    if (!isGateCommandHashValid(gateCmd, task.gateCommandSha256)) {
      const reason = task.gateCommandSha256
        ? "gateCommand SHA-256 mismatch — pending approval (0 shell, 0 LLM calls)"
        : "gateCommand missing SHA-256 approval — pending approval (0 shell, 0 LLM calls)"
      const auditEntry: CronGateAuditEntry = {
        taskId: task.id,
        ...(task.label ? { label: task.label } : {}),
        slotMs,
        evaluatedAtMs,
        gateCommand: gateCmd,
        outcome: "pending_approval",
        exitCode: null,
        durationMs: 0,
        summary: reason
      }
      this.recordGateAuditEntry(auditEntry, task.scope)
      try {
        this.onGateSkipped?.(auditEntry)
      } catch {
        // ignore observer errors
      }
      return { passed: false, outcome: "pending_approval", auditEntry }
    }

    const timeoutMs =
      task.gateTimeoutMs !== undefined && task.gateTimeoutMs > 0
        ? task.gateTimeoutMs
        : DEFAULT_CRON_GATE_TIMEOUT_MS
    const startedAt = Date.now()
    const res = await this.runGateCommand(gateCmd, {
      cwd: this.cwd,
      timeoutMs
    })
    const durationMs = Math.max(0, Date.now() - startedAt)
    const passed = !res.timedOut && res.exitCode === 0
    const outcome: CronGateAuditEntry["outcome"] = passed
      ? "passed"
      : res.timedOut
        ? "skipped_timeout"
        : "skipped_nonzero"
    const summary = passed
      ? `cron gate passed (${durationMs}ms)`
      : res.timedOut
        ? `cron gate timed out after ${timeoutMs}ms (0 LLM calls)`
        : `cron gate exited ${String(res.exitCode)} (0 LLM calls)${res.outputSummary ? `: ${res.outputSummary}` : ""}`
    const auditEntry: CronGateAuditEntry = {
      taskId: task.id,
      ...(task.label ? { label: task.label } : {}),
      slotMs,
      evaluatedAtMs,
      gateCommand: gateCmd,
      outcome,
      exitCode: res.exitCode,
      durationMs,
      summary
    }
    this.recordGateAuditEntry(auditEntry, task.scope)
    if (!passed) {
      try {
        this.onGateSkipped?.(auditEntry)
      } catch {
        // ignore observer errors
      }
    }
    return { passed, outcome, auditEntry }
  }

  /**
   * Evaluates all enabled session & durable tasks due at `<= nowMs`.
   * Durable tasks acquire a multi-session `O_EXCL` slot lease before firing so two
   * terminals in the same repository never double-fire the same scheduled slot.
   */
  async tick(nowMs: number = this.now()): Promise<ReadonlyArray<CronFireEvent>> {
    if (this.disposed) return []
    const fired: Array<CronFireEvent> = []

    // 1. Session-scoped tasks (owned exclusively by this session)
    for (const task of [...this.sessionTasks.values()]) {
      if (!task.enabled || task.nextFireAtMs > nowMs) continue
      const parsed = validateCronExpression(task.expression)
      if (!parsed.ok) continue

      const slotMs = task.nextSlotMs
      const nextSlotMs = nextCronSlotTime(parsed.parsed, Math.max(nowMs, slotMs))
      const jitterMs = computeCronJitterMs(task.id, task.maxJitterMs)
      const gateRes = await this.evaluateTaskGateDetailed(task, slotMs, nowMs)
      if (this.disposed) return fired
      const approvalStatus: ScheduledTaskApprovalStatus =
        gateRes.outcome === "pending_approval"
          ? "pending_approval"
          : resolveTaskApprovalStatus(task)
      const updated: ScheduledCronTask = {
        ...task,
        ...(gateRes.passed ? { lastFiredAtMs: nowMs } : {}),
        ...(task.gateCommand ? { gateApprovalStatus: approvalStatus } : {}),
        ...(gateRes.auditEntry
          ? {
              lastGateOutcome: gateRes.auditEntry.outcome,
              lastGateSummary: gateRes.auditEntry.summary
            }
          : {}),
        lastScheduledSlotMs: slotMs,
        nextSlotMs,
        nextFireAtMs: nextSlotMs + jitterMs
      }
      this.sessionTasks.set(task.id, updated)
      if (!gateRes.passed) continue

      const event: CronFireEvent = {
        task: updated,
        slotMs,
        firedAtMs: nowMs,
        sessionId: this.sessionId
      }
      fired.push(event)
      if (this.onFire) {
        await this.onFire(event)
      }
    }

    // 2. Durable workspace tasks (protected by multi-session O_EXCL slot lease)
    const durableTasks = readDurableTasksFromFile(this.durableStorePath)
    for (const task of durableTasks) {
      if (!task.enabled || task.nextFireAtMs > nowMs) continue
      const parsed = validateCronExpression(task.expression)
      if (!parsed.ok) continue

      const slotMs = task.nextSlotMs
      const lease = acquireCronLease({
        leaseDir: this.leaseDir,
        jobId: task.id,
        slotMs,
        sessionId: this.sessionId,
        nowMs,
        staleLeaseMs: this.staleLeaseMs,
        isPidAlive: this.isPidAlive
      })
      if (!lease.acquired) {
        continue
      }

      try {
        const nextSlotMs = nextCronSlotTime(parsed.parsed, Math.max(nowMs, slotMs))
        const jitterMs = computeCronJitterMs(task.id, task.maxJitterMs)
        const gateRes = await this.evaluateTaskGateDetailed(task, slotMs, nowMs)
        const approvalStatus: ScheduledTaskApprovalStatus =
          gateRes.outcome === "pending_approval"
            ? "pending_approval"
            : resolveTaskApprovalStatus(task)
        let updatedTask: ScheduledCronTask = {
          ...task,
          ...(gateRes.passed ? { lastFiredAtMs: nowMs } : {}),
          ...(task.gateCommand ? { gateApprovalStatus: approvalStatus } : {}),
          ...(gateRes.auditEntry
            ? {
                lastGateOutcome: gateRes.auditEntry.outcome,
                lastGateSummary: gateRes.auditEntry.summary
              }
            : {}),
          lastScheduledSlotMs: slotMs,
          nextSlotMs,
          nextFireAtMs: nextSlotMs + jitterMs
        }

        this.mutateDurableTasks((all) => {
          const idx = all.findIndex((t) => t.id === task.id)
          if (idx >= 0) {
            updatedTask = {
              ...all[idx]!,
              ...(gateRes.passed ? { lastFiredAtMs: nowMs } : {}),
              ...(task.gateCommand ? { gateApprovalStatus: approvalStatus } : {}),
              ...(gateRes.auditEntry
                ? {
                    lastGateOutcome: gateRes.auditEntry.outcome,
                    lastGateSummary: gateRes.auditEntry.summary
                  }
                : {}),
              lastScheduledSlotMs: slotMs,
              nextSlotMs,
              nextFireAtMs: nextSlotMs + jitterMs
            }
            all[idx] = updatedTask
          }
        })

        lease.markCompleted()
        this.missedTasks = this.missedTasks.filter((m) => m.taskId !== task.id)
        if (!gateRes.passed) continue

        const event: CronFireEvent = {
          task: updatedTask,
          slotMs,
          firedAtMs: nowMs,
          sessionId: this.sessionId,
          leasePath: lease.leasePath
        }
        fired.push(event)
        if (this.onFire) {
          await this.onFire(event)
        }
      } catch (err) {
        lease.release()
        throw err
      }
    }

    if (fired.length > 0 && this.preWakeupWarmCacheCheck) {
      await this.evaluatePreWakeupWarmCache(nowMs)
    }

    return fired
  }

  start(): void {
    if (this.disposed || this.timer) return
    this.timer = setInterval(() => {
      void this.tick()
    }, this.pollIntervalMs)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = undefined
    }
  }

  isDisposed(): boolean {
    return this.disposed
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.stop()
    const hooks = [...this.disposeHooks]
    this.disposeHooks.clear()
    for (const fn of hooks) {
      try {
        fn()
      } catch {
        // Ignore cleanup hook errors
      }
    }
  }

  formatMissedTasksNotice(): string {
    if (this.missedTasks.length === 0) return ""
    const lines = this.missedTasks.map(
      (m) =>
        `  • ${m.taskId} (${m.expression}): missed ${m.missedCount} run${m.missedCount === 1 ? "" : "s"} (latest ${new Date(m.lastMissedAtMs).toISOString()}) — ${m.label ?? m.prompt.slice(0, 72)}`
    )
    return [`Missed scheduled workspace tasks detected on startup (${this.missedTasks.length}):`, ...lines].join(
      "\n"
    )
  }

  formatList(): string {
    const tasks = this.listTasks()
    const lines: Array<string> = []
    if (this.missedTasks.length > 0) {
      lines.push(this.formatMissedTasksNotice(), "")
    }
    if (tasks.length === 0) {
      lines.push("No scheduled cron tasks.")
      lines.push(`Durable store: ${this.durableStorePath}`)
      lines.push("Usage: /cron [list | delete <id>]   (or use the `cron_create` tool)")
      return lines.join("\n")
    }
    lines.push(`Scheduled cron tasks (${tasks.length}):`)
    for (const t of tasks) {
      const nextIso = new Date(t.nextFireAtMs).toISOString()
      const lastPart = t.lastFiredAtMs ? ` · last ${new Date(t.lastFiredAtMs).toISOString()}` : ""
      const labelPart = t.label ? `${t.label}: ` : ""
      lines.push(
        `  • ${t.id} [${t.scope}] (${t.expression}) next=${nextIso}${lastPart} — ${labelPart}${t.prompt.slice(0, 80)}`
      )
    }
    lines.push("")
    lines.push("Commands: /cron [list | delete <id>]")
    return lines.join("\n")
  }
}
