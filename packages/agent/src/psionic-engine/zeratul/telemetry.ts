/**
 * Zeratul v0 Structured Attribution Telemetry (`zeratul.trace.v1`).
 *
 * Emits per-turn attribution frames compatible with `DurableTelemetry`, `ATIF`, and
 * `/earn` redaction scrubbing so Ironwood training jobs can score `Zealot` cartridge
 * calibration, context savings, `Flag-Sec` catches, and `Verify` rejects.
 */
import * as Schema from "effect/Schema"
import { deriveDurableSpanId, deriveDurableTraceId } from "../DurableTelemetry.ts"
import { scrubSplitEgressText } from "../../sandbox/secretScrubber.ts"
import { ZeratulActionZoneSchema, type ZeratulActionZone } from "./actionGate.ts"
import { ZeratulStackPin } from "./stackPin.ts"

export const ZERATUL_TRACE_SCHEMA_ID = "zeratul.trace.v1" as const

export const ZeratulLatencyBreakdown = Schema.Struct({
  routeMs: Schema.Number,
  actionMs: Schema.optionalKey(Schema.Number),
  evidenceMs: Schema.Number,
  metaAttnMs: Schema.Number,
  flagSecMs: Schema.Number,
  verifyMs: Schema.Number,
  totalMs: Schema.Number,
  calls: Schema.Int
})
export interface ZeratulLatencyBreakdown extends Schema.Schema.Type<
  typeof ZeratulLatencyBreakdown
> {}

export const ZeratulTelemetryOutcome = Schema.Literals([
  "passed",
  "failed",
  "aborted",
  "rework_required"
])
export type ZeratulTelemetryOutcome = typeof ZeratulTelemetryOutcome.Type

export const ZeratulTelemetryFrame = Schema.Struct({
  schema: Schema.Literal(ZERATUL_TRACE_SCHEMA_ID),
  traceId: Schema.String,
  spanId: Schema.String,
  sessionId: Schema.String,
  turnId: Schema.String,
  turnNumber: Schema.Int,
  timestamp: Schema.String,
  stackPin: ZeratulStackPin,
  roundsExecuted: Schema.Int,
  zealotLatenciesMs: ZeratulLatencyBreakdown,
  craftedContextTokens: Schema.Int,
  maxRoundCraftedTokens: Schema.Int,
  savedTokensVsAppend: Schema.Int,
  evidenceHitRate: Schema.Number,
  flagSecFindings: Schema.Int,
  verifyRejects: Schema.Int,
  system2Escalations: Schema.Int,
  outcome: ZeratulTelemetryOutcome,
  wallMs: Schema.Number,
  localTokens: Schema.Int,
  cloudUsd: Schema.Number,
  duplicateProbesBlocked: Schema.optionalKey(Schema.Int),
  noToolIntentNudges: Schema.optionalKey(Schema.Int),
  actionZone: Schema.optionalKey(ZeratulActionZoneSchema),
  lockedTool: Schema.optionalKey(Schema.String),
  actionLatencyMs: Schema.optionalKey(Schema.Number),
  fenixExecReceipts: Schema.optionalKey(Schema.Array(Schema.Record(Schema.String, Schema.Unknown)))
})
export interface ZeratulTelemetryFrame extends Schema.Schema.Type<typeof ZeratulTelemetryFrame> {}

export function buildScrubbedZeratulTelemetryFrame(input: {
  readonly sessionId: string
  readonly turnId: string
  readonly turnNumber: number
  readonly stackPin: ZeratulStackPin
  readonly roundsExecuted: number
  readonly zealotLatenciesMs: ZeratulLatencyBreakdown
  readonly craftedContextTokens: number
  readonly maxRoundCraftedTokens: number
  readonly savedTokensVsAppend: number
  readonly evidenceHitRate: number
  readonly flagSecFindings: number
  readonly verifyRejects: number
  readonly system2Escalations: number
  readonly outcome: ZeratulTelemetryOutcome
  readonly wallMs: number
  readonly localTokens: number
  readonly cloudUsd?: number | undefined
  readonly timestamp?: string | undefined
  readonly duplicateProbesBlocked?: number | undefined
  readonly noToolIntentNudges?: number | undefined
  readonly actionZone?: ZeratulActionZone | undefined
  readonly lockedTool?: string | undefined
  readonly actionLatencyMs?: number | undefined
  readonly fenixExecReceipts?: ReadonlyArray<Record<string, unknown>> | undefined
}): ZeratulTelemetryFrame {
  const safeSessionId = scrubSplitEgressText(input.sessionId).text
  const safeTurnId = scrubSplitEgressText(input.turnId).text
  const traceId = deriveDurableTraceId(safeSessionId, safeTurnId)
  const spanId = deriveDurableSpanId(safeSessionId, safeTurnId, "zeratul")

  return {
    schema: ZERATUL_TRACE_SCHEMA_ID,
    traceId,
    spanId,
    sessionId: safeSessionId,
    turnId: safeTurnId,
    turnNumber: Math.max(1, Math.floor(input.turnNumber)),
    timestamp: input.timestamp ?? new Date().toISOString(),
    stackPin: {
      ...input.stackPin,
      executor: {
        ...input.stackPin.executor,
        modelId: scrubSplitEgressText(input.stackPin.executor.modelId).text
      }
    },
    roundsExecuted: Math.max(0, Math.floor(input.roundsExecuted)),
    zealotLatenciesMs: {
      routeMs: Number(Math.max(0, input.zealotLatenciesMs.routeMs).toFixed(3)),
      ...(input.zealotLatenciesMs.actionMs !== undefined
        ? { actionMs: Number(Math.max(0, input.zealotLatenciesMs.actionMs).toFixed(3)) }
        : {}),
      evidenceMs: Number(Math.max(0, input.zealotLatenciesMs.evidenceMs).toFixed(3)),
      metaAttnMs: Number(Math.max(0, input.zealotLatenciesMs.metaAttnMs).toFixed(3)),
      flagSecMs: Number(Math.max(0, input.zealotLatenciesMs.flagSecMs).toFixed(3)),
      verifyMs: Number(Math.max(0, input.zealotLatenciesMs.verifyMs).toFixed(3)),
      totalMs: Number(Math.max(0, input.zealotLatenciesMs.totalMs).toFixed(3)),
      calls: Math.max(0, Math.floor(input.zealotLatenciesMs.calls))
    },
    craftedContextTokens: Math.max(0, Math.floor(input.craftedContextTokens)),
    maxRoundCraftedTokens: Math.max(0, Math.floor(input.maxRoundCraftedTokens)),
    savedTokensVsAppend: Math.max(0, Math.floor(input.savedTokensVsAppend)),
    evidenceHitRate: Number(Math.max(0, Math.min(1, input.evidenceHitRate)).toFixed(4)),
    flagSecFindings: Math.max(0, Math.floor(input.flagSecFindings)),
    verifyRejects: Math.max(0, Math.floor(input.verifyRejects)),
    system2Escalations: Math.max(0, Math.floor(input.system2Escalations)),
    outcome: input.outcome,
    wallMs: Number(Math.max(0, input.wallMs).toFixed(2)),
    localTokens: Math.max(0, Math.floor(input.localTokens)),
    cloudUsd: Number(Math.max(0, input.cloudUsd ?? 0).toFixed(6)),
    ...(input.duplicateProbesBlocked !== undefined && input.duplicateProbesBlocked > 0
      ? { duplicateProbesBlocked: Math.floor(input.duplicateProbesBlocked) }
      : {}),
    ...(input.noToolIntentNudges !== undefined && input.noToolIntentNudges > 0
      ? { noToolIntentNudges: Math.floor(input.noToolIntentNudges) }
      : {}),
    ...(input.actionZone !== undefined ? { actionZone: input.actionZone } : {}),
    ...(input.lockedTool !== undefined && input.lockedTool.trim().length > 0
      ? { lockedTool: scrubSplitEgressText(input.lockedTool.trim()).text }
      : {}),
    ...(input.actionLatencyMs !== undefined
      ? { actionLatencyMs: Number(Math.max(0, input.actionLatencyMs).toFixed(3)) }
      : {}),
    ...(input.fenixExecReceipts && input.fenixExecReceipts.length > 0
      ? { fenixExecReceipts: [...input.fenixExecReceipts] }
      : {})
  }
}

export function formatCompactTokenCount(tokens: number): string {
  if (tokens >= 1_000) {
    return `${(tokens / 1_000).toFixed(1)}K`
  }
  return `${Math.max(0, Math.round(tokens))}`
}

/**
 * Darklit v2 status cue (`<= 5` words, `< 2` mid-dots per string, zero ALL-CAPS chrome labels).
 * Example: `"S1 1.2ms, 2.1K ctx"` (renders alongside `"Zeratul"` as `"Zeratul · S1 1.2ms, 2.1K ctx"`).
 */
export function formatZeratulStatusSummary(input: {
  readonly s1LatencyMs: number
  readonly craftedContextTokens: number
  readonly fallback: boolean
  readonly downloading?: boolean | undefined
}): string {
  const ctxPart = `${formatCompactTokenCount(input.craftedContextTokens)} ctx`
  if (input.downloading) {
    return `Zealot dl, ${ctxPart}`
  }
  if (input.fallback) {
    return `Layer-1, ${ctxPart}`
  }
  const msStr =
    input.s1LatencyMs < 10
      ? `${input.s1LatencyMs.toFixed(1)}ms`
      : `${Math.round(input.s1LatencyMs)}ms`
  return `S1 ${msStr}, ${ctxPart}`
}
