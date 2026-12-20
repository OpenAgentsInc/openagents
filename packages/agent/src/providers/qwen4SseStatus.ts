// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14338)
/**
 * Lightweight `: oa-status <json>` SSE prefill/KV progress heartbeat parser and
 * `X-Psionic-Wire: v2` header detector (`#14957`, `TC-04`).
 *
 * Extracted from `qwen4XmlToolCalls.ts` so `LocalPsionicProviderLayer` and `CloudProvidersLayer`
 * consume `: oa-status` heartbeats without pulling non-`v2` XML fallback parsers.
 */
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"

export const OA_STATUS_COMMENT_PREFIX = ": oa-status "

const StatusJsonRecordSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
const decodeStatusJsonRecordOption = Schema.decodeUnknownOption(StatusJsonRecordSchema)

export interface PsionicQwen4SseStatus {
  readonly phase: string
  readonly detail?: string | undefined
  readonly promptTokens?: number | undefined
  readonly cachedTokens?: number | undefined
  readonly prefillDone?: number | undefined
  readonly prefillTotal?: number | undefined
  readonly prefillTps?: number | undefined
}

export function isPsionicQwen4WireV2Response(response: Pick<Response, "headers">): boolean {
  return response.headers.get("x-psionic-wire")?.trim().toLowerCase() === "v2"
}

export function parsePsionicQwen4SseStatusLine(line: string): PsionicQwen4SseStatus | null {
  const cleanLine = line.endsWith("\r") ? line.slice(0, -1) : line
  if (!cleanLine.startsWith(OA_STATUS_COMMENT_PREFIX)) return null
  const jsonPart = cleanLine.slice(OA_STATUS_COMMENT_PREFIX.length).trim()
  if (!jsonPart.startsWith("{")) return null
  const parsedOpt = decodeStatusJsonRecordOption(jsonPart)
  if (Option.isNone(parsedOpt)) return null
  const rec = parsedOpt.value
  const phase = typeof rec["phase"] === "string" ? rec["phase"].trim() : ""
  if (phase.length === 0) return null
  const detail =
    typeof rec["detail"] === "string" && rec["detail"].trim().length > 0
      ? rec["detail"].trim()
      : undefined
  const asPosNum = (key: string): number | undefined => {
    const v = rec[key]
    return typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined
  }
  const promptTokens = asPosNum("prompt_tokens")
  const cachedTokens = asPosNum("cached_tokens")
  const prefillDone = asPosNum("prefill_done")
  const prefillTotal = asPosNum("prefill_total")
  const prefillTps = asPosNum("prefill_tps")
  return {
    phase,
    ...(detail !== undefined ? { detail } : {}),
    ...(promptTokens !== undefined ? { promptTokens } : {}),
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
    ...(prefillDone !== undefined ? { prefillDone } : {}),
    ...(prefillTotal !== undefined ? { prefillTotal } : {}),
    ...(prefillTps !== undefined ? { prefillTps } : {})
  }
}
