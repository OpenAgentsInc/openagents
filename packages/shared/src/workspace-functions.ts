/**
 * Serverless Functions (`openagents.function.*`), Decoupled `RRULE` Schedules
 * (`openagents.schedule.*`), and Calibrated Single-Pass Decisions
 * (`openagents.model.decide`, #14472).
 *
 * Mirrors `#authority` `runtime/cloud/workspace-function-schedule-policy.coax`
 * (`73/73` mutants killed, `0` survived).
 */
import type { CutoffDecisionKind } from "./autonomous-substrate.ts"

export const FN_MAX_SOURCE_BYTES = 1_048_576
export const FN_MAX_SYNC_TIMEOUT_SEC = 60
export const FN_MAX_BG_TIMEOUT_SEC = 1_740
export const FN_MAX_WORKLOAD_TTL_SEC = 300
export const FN_MAX_LOG_BYTES = 65_536
export const DECIDE_MAX_QUESTIONS = 25
export const DECIDE_MAX_CONTEXT_BYTES = 262_144

export type WorkspaceFunctionRuntime = "nodejs24" | "python3"
export type WorkspaceFunctionLifecycleState =
  | "created"
  | "source_uploaded"
  | "built"
  | "deployed"
  | "active"

const LIFECYCLE_CODE: Readonly<Record<WorkspaceFunctionLifecycleState, number>> = {
  created: 0,
  source_uploaded: 1,
  built: 2,
  deployed: 3,
  active: 4
}

/**
 * Mirrors `fn_can_build` in `runtime/cloud/workspace-function-schedule-policy.coax`.
 */
export const canBuildWorkspaceFunction = (
  state: WorkspaceFunctionLifecycleState,
  sourceBytes: number
): boolean => {
  const code = LIFECYCLE_CODE[state]
  return (
    code >= 1 &&
    code <= 4 &&
    Number.isInteger(sourceBytes) &&
    sourceBytes >= 1 &&
    sourceBytes <= FN_MAX_SOURCE_BYTES
  )
}

/**
 * Mirrors `fn_admit_invoke` in `runtime/cloud/workspace-function-schedule-policy.coax`.
 */
export const admitFunctionInvoke = (params: {
  readonly isActive: boolean
  readonly isSync: boolean
  readonly timeoutSec: number
  readonly workloadTtlSec: number
  readonly cutoffHardTripped: boolean
}): "ok" | "cutoff" | "not_active" | "bad_bounds" => {
  if (params.cutoffHardTripped) return "cutoff"
  if (!params.isActive) return "not_active"
  if (
    !Number.isInteger(params.workloadTtlSec) ||
    params.workloadTtlSec < 1 ||
    params.workloadTtlSec > FN_MAX_WORKLOAD_TTL_SEC
  ) {
    return "bad_bounds"
  }
  if (!Number.isInteger(params.timeoutSec) || params.timeoutSec < 1) return "bad_bounds"
  if (params.isSync) {
    if (params.timeoutSec > FN_MAX_SYNC_TIMEOUT_SEC) return "bad_bounds"
  } else if (params.timeoutSec > FN_MAX_BG_TIMEOUT_SEC) {
    return "bad_bounds"
  }
  return "ok"
}

export type ScheduleFrequency = "MINUTELY" | "HOURLY" | "DAILY" | "WEEKLY"

const FREQ_KIND_CODE: Readonly<Record<ScheduleFrequency, number>> = {
  MINUTELY: 1,
  HOURLY: 2,
  DAILY: 3,
  WEEKLY: 4
}

/**
 * Mirrors `sched_rrule_admit` in `runtime/cloud/workspace-function-schedule-policy.coax`.
 */
export const admitScheduleRrule = (freq: ScheduleFrequency, interval: number): boolean => {
  const code = FREQ_KIND_CODE[freq] ?? 0
  return (
    code >= 1 &&
    code <= 4 &&
    Number.isInteger(interval) &&
    interval >= 1 &&
    interval <= 1_000
  )
}

/**
 * Mirrors `sched_effective_interval_sec` in `runtime/cloud/workspace-function-schedule-policy.coax`.
 */
export const computeEffectiveScheduleIntervalSec = (params: {
  readonly baseIntervalSec: number
  readonly paused: boolean
  readonly cutoffDecision: CutoffDecisionKind
}): number => {
  const isHard =
    params.cutoffDecision === "cutoff_credit_event" ||
    params.cutoffDecision === "cutoff_balance_floor" ||
    params.cutoffDecision === "cutoff_tag_spend_cap" ||
    params.cutoffDecision === "cutoff_failure_streak"
  if (params.paused || isHard || params.baseIntervalSec < 60) return 0
  if (params.cutoffDecision === "soft_tier_85_conserve") {
    return params.baseIntervalSec * 2
  }
  return params.baseIntervalSec
}

export interface ParsedScheduleRrule {
  readonly freq: ScheduleFrequency
  readonly interval: number
  readonly baseIntervalSec: number
  readonly byHour?: number | undefined
  readonly byMinute?: number | undefined
}

export const isValidIanaTimezone = (tz: string): boolean => {
  const clean = tz.trim()
  if (clean.length === 0) return false
  try {
    Intl.DateTimeFormat("en-US", { timeZone: clean })
    return true
  } catch {
    return false
  }
}

export const parseScheduleRrule = (
  rawRrule: string
): { readonly ok: true; readonly value: ParsedScheduleRrule } | { readonly ok: false; readonly reason: string } => {
  const cleaned = rawRrule.trim().replace(/^RRULE:/i, "")
  if (cleaned.length === 0) return { ok: false, reason: "Empty RRULE string." }
  const kv = new Map<string, string>()
  for (const part of cleaned.split(";")) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const eqIdx = trimmed.indexOf("=")
    if (eqIdx <= 0) return { ok: false, reason: `Malformed RRULE token '${trimmed}'.` }
    kv.set(trimmed.slice(0, eqIdx).toUpperCase(), trimmed.slice(eqIdx + 1).toUpperCase())
  }
  const freqRaw = kv.get("FREQ")
  if (
    freqRaw !== "MINUTELY" &&
    freqRaw !== "HOURLY" &&
    freqRaw !== "DAILY" &&
    freqRaw !== "WEEKLY"
  ) {
    return {
      ok: false,
      reason: "RRULE FREQ must be MINUTELY, HOURLY, DAILY, or WEEKLY."
    }
  }
  const intervalRaw = kv.has("INTERVAL") ? Number.parseInt(kv.get("INTERVAL")!, 10) : 1
  if (!admitScheduleRrule(freqRaw, intervalRaw)) {
    return { ok: false, reason: "RRULE INTERVAL must be an integer in 1..1000." }
  }
  const unitSec =
    freqRaw === "MINUTELY"
      ? 60
      : freqRaw === "HOURLY"
        ? 3_600
        : freqRaw === "DAILY"
          ? 86_400
          : 604_800

  let byHour: number | undefined
  if (kv.has("BYHOUR")) {
    const h = Number.parseInt(kv.get("BYHOUR")!, 10)
    if (!Number.isInteger(h) || h < 0 || h > 23) {
      return { ok: false, reason: "RRULE BYHOUR must be 0..23." }
    }
    byHour = h
  }
  let byMinute: number | undefined
  if (kv.has("BYMINUTE")) {
    const m = Number.parseInt(kv.get("BYMINUTE")!, 10)
    if (!Number.isInteger(m) || m < 0 || m > 59) {
      return { ok: false, reason: "RRULE BYMINUTE must be 0..59." }
    }
    byMinute = m
  }

  return {
    ok: true,
    value: {
      freq: freqRaw,
      interval: intervalRaw,
      baseIntervalSec: unitSec * intervalRaw,
      ...(byHour !== undefined ? { byHour } : {}),
      ...(byMinute !== undefined ? { byMinute } : {})
    }
  }
}

export const computeUpcomingScheduleFiresMs = (params: {
  readonly parsed: ParsedScheduleRrule
  readonly fromMs: number
  readonly effectiveIntervalSec: number
  readonly count?: number | undefined
}): ReadonlyArray<number> => {
  const count = params.count ?? 5
  if (params.effectiveIntervalSec <= 0 || count <= 0) return []
  const stepMs = params.effectiveIntervalSec * 1000
  const alignedStart = Math.ceil((params.fromMs + 1) / 60_000) * 60_000
  const out: Array<number> = []
  for (let i = 0; i < count; i += 1) {
    out.push(alignedStart + i * stepMs)
  }
  return out
}

// ---- Lightweight JSON Schema Contract Validator ----

export const validateJsonAgainstContract = (
  schema: Readonly<Record<string, unknown>> | null | undefined,
  value: unknown,
  pathPrefix = "$"
): { readonly ok: true } | { readonly ok: false; readonly reason: string } => {
  if (!schema || Object.keys(schema).length === 0) return { ok: true }
  const expectedType = schema["type"]
  if (typeof expectedType === "string") {
    if (expectedType === "object") {
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        return { ok: false, reason: `${pathPrefix}: expected object` }
      }
    } else if (expectedType === "array") {
      if (!Array.isArray(value)) return { ok: false, reason: `${pathPrefix}: expected array` }
    } else if (expectedType === "string") {
      if (typeof value !== "string") return { ok: false, reason: `${pathPrefix}: expected string` }
      if (typeof schema["minLength"] === "number" && value.length < schema["minLength"]) {
        return { ok: false, reason: `${pathPrefix}: string shorter than minLength ${schema["minLength"]}` }
      }
      if (typeof schema["maxLength"] === "number" && value.length > schema["maxLength"]) {
        return { ok: false, reason: `${pathPrefix}: string exceeds maxLength ${schema["maxLength"]}` }
      }
    } else if (expectedType === "number" || expectedType === "integer") {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return { ok: false, reason: `${pathPrefix}: expected ${expectedType}` }
      }
      if (expectedType === "integer" && !Number.isInteger(value)) {
        return { ok: false, reason: `${pathPrefix}: expected integer` }
      }
      if (typeof schema["minimum"] === "number" && value < schema["minimum"]) {
        return { ok: false, reason: `${pathPrefix}: below minimum ${schema["minimum"]}` }
      }
      if (typeof schema["maximum"] === "number" && value > schema["maximum"]) {
        return { ok: false, reason: `${pathPrefix}: above maximum ${schema["maximum"]}` }
      }
    } else if (expectedType === "boolean") {
      if (typeof value !== "boolean") return { ok: false, reason: `${pathPrefix}: expected boolean` }
    } else if (expectedType === "null") {
      if (value !== null) return { ok: false, reason: `${pathPrefix}: expected null` }
    }
  }

  if (Array.isArray(schema["enum"]) && !schema["enum"].some((item) => item === value)) {
    return { ok: false, reason: `${pathPrefix}: value not in allowed enum` }
  }

  if (value !== null && typeof value === "object" && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>
    if (Array.isArray(schema["required"])) {
      for (const reqKey of schema["required"]) {
        if (typeof reqKey === "string" && !(reqKey in rec)) {
          return { ok: false, reason: `${pathPrefix}: missing required field '${reqKey}'` }
        }
      }
    }
    if (schema["properties"] && typeof schema["properties"] === "object") {
      for (const [propKey, propSchema] of Object.entries(
        schema["properties"] as Record<string, unknown>
      )) {
        if (propKey in rec && propSchema && typeof propSchema === "object") {
          const sub = validateJsonAgainstContract(
            propSchema as Record<string, unknown>,
            rec[propKey],
            `${pathPrefix}.${propKey}`
          )
          if (!sub.ok) return sub
        }
      }
    }
  }

  return { ok: true }
}

// ---- Single-Pass Calibrated Structured Decisions (`openagents.model.decide`) ----

export type DecideQuestionSpec =
  | {
      readonly id: string
      readonly kind: "boolean"
      readonly prompt: string
      readonly positive_signals?: ReadonlyArray<string> | undefined
      readonly negative_signals?: ReadonlyArray<string> | undefined
    }
  | {
      readonly id: string
      readonly kind: "choice"
      readonly prompt: string
      readonly options: ReadonlyArray<string>
    }
  | {
      readonly id: string
      readonly kind: "score"
      readonly prompt: string
      readonly min?: number | undefined
      readonly max?: number | undefined
    }
  | {
      readonly id: string
      readonly kind: "box"
      readonly prompt: string
    }

export interface DecideAnswerRecord {
  readonly id: string
  readonly kind: "boolean" | "choice" | "score" | "box"
  readonly refused: boolean
  readonly reason?: string | undefined
  readonly value: boolean | string | number | { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null
  readonly confidence: number
}

/**
 * Mirrors `decide_batch_admit` in `runtime/cloud/workspace-function-schedule-policy.coax`.
 */
export const admitDecideBatch = (params: {
  readonly questionCount: number
  readonly contextBytes: number
}): boolean =>
  Number.isInteger(params.questionCount) &&
  params.questionCount >= 1 &&
  params.questionCount <= DECIDE_MAX_QUESTIONS &&
  Number.isInteger(params.contextBytes) &&
  params.contextBytes >= 1 &&
  params.contextBytes <= DECIDE_MAX_CONTEXT_BYTES

export const evaluateCalibratedDecideBatch = (params: {
  readonly context: string
  readonly evidence?: Readonly<Record<string, unknown>> | undefined
  readonly questions: ReadonlyArray<DecideQuestionSpec>
}): ReadonlyArray<DecideAnswerRecord> => {
  const lowerCtx = params.context.toLowerCase()
  const ev = params.evidence ?? {}

  return params.questions.map((q): DecideAnswerRecord => {
    // Explicit structured evidence override by question id if present
    if (Object.prototype.hasOwnProperty.call(ev, q.id)) {
      const direct = ev[q.id]
      if (direct === null || direct === undefined) {
        return {
          id: q.id,
          kind: q.kind,
          refused: true,
          reason: "insufficient_evidence",
          value: null,
          confidence: 0
        }
      }
      if (q.kind === "boolean" && typeof direct === "boolean") {
        return { id: q.id, kind: "boolean", refused: false, value: direct, confidence: 0.96 }
      }
      if (q.kind === "choice" && typeof direct === "string" && q.options.includes(direct)) {
        return { id: q.id, kind: "choice", refused: false, value: direct, confidence: 0.95 }
      }
      if (q.kind === "score" && typeof direct === "number" && Number.isFinite(direct)) {
        const min = q.min ?? 0
        const max = q.max ?? 1
        const clamped = Math.max(min, Math.min(max, direct))
        return { id: q.id, kind: "score", refused: false, value: clamped, confidence: 0.94 }
      }
      if (
        q.kind === "box" &&
        typeof direct === "object" &&
        direct !== null &&
        typeof (direct as any).x === "number" &&
        typeof (direct as any).y === "number" &&
        typeof (direct as any).width === "number" &&
        typeof (direct as any).height === "number"
      ) {
        const b = direct as { x: number; y: number; width: number; height: number }
        return {
          id: q.id,
          kind: "box",
          refused: false,
          value: { x: b.x, y: b.y, width: b.width, height: b.height },
          confidence: 0.93
        }
      }
    }

    if (q.kind === "boolean") {
      const pos = q.positive_signals ?? ["true", "yes", "pass", "regression", "urgent", "approved"]
      const neg = q.negative_signals ?? ["false", "no", "noise", "clean", "healthy", "rejected"]
      const posHits = pos.filter((s) => lowerCtx.includes(s.toLowerCase())).length
      const negHits = neg.filter((s) => lowerCtx.includes(s.toLowerCase())).length
      if (posHits === 0 && negHits === 0) {
        return {
          id: q.id,
          kind: "boolean",
          refused: true,
          reason: "insufficient_evidence",
          value: null,
          confidence: 0
        }
      }
      const val = posHits >= negHits
      const conf = Number(Math.min(0.95, 0.6 + 0.1 * Math.abs(posHits - negHits)).toFixed(2))
      return { id: q.id, kind: "boolean", refused: false, value: val, confidence: conf }
    }

    if (q.kind === "choice") {
      let bestOpt: string | null = null
      let bestHits = 0
      for (const opt of q.options) {
        const tokens = opt
          .toLowerCase()
          .split(/[^a-z0-9]+/)
          .filter((t) => t.length >= 2)
        const hits = tokens.filter((t) => lowerCtx.includes(t)).length
        if (hits > bestHits) {
          bestHits = hits
          bestOpt = opt
        }
      }
      if (!bestOpt) {
        return {
          id: q.id,
          kind: "choice",
          refused: true,
          reason: "insufficient_evidence",
          value: null,
          confidence: 0
        }
      }
      return {
        id: q.id,
        kind: "choice",
        refused: false,
        value: bestOpt,
        confidence: Number(Math.min(0.94, 0.65 + 0.1 * bestHits).toFixed(2))
      }
    }

    if (q.kind === "score") {
      const numMatch = /\bscore\s*[:=]\s*(-?\d+(?:\.\d+)?)/i.exec(params.context)
      if (!numMatch) {
        return {
          id: q.id,
          kind: "score",
          refused: true,
          reason: "insufficient_evidence",
          value: null,
          confidence: 0
        }
      }
      const parsed = Number.parseFloat(numMatch[1]!)
      const min = q.min ?? 0
      const max = q.max ?? 1
      return {
        id: q.id,
        kind: "score",
        refused: false,
        value: Math.max(min, Math.min(max, parsed)),
        confidence: 0.88
      }
    }

    // q.kind === "box"
    const boxMatch = /\bbox\s*[:=]\s*\[(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\]/i.exec(
      params.context
    )
    if (!boxMatch) {
      return {
        id: q.id,
        kind: "box",
        refused: true,
        reason: "insufficient_evidence",
        value: null,
        confidence: 0
      }
    }
    return {
      id: q.id,
      kind: "box",
      refused: false,
      value: {
        x: Number.parseInt(boxMatch[1]!, 10),
        y: Number.parseInt(boxMatch[2]!, 10),
        width: Number.parseInt(boxMatch[3]!, 10),
        height: Number.parseInt(boxMatch[4]!, 10)
      },
      confidence: 0.9
    }
  })
}
