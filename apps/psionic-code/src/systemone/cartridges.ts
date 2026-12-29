/**
 * Layer 2 — System One ZCT1 v2 Zealot Cartridge Clients (Route, Meta-Attn, Evidence, Flag-Sec).
 *
 * Consumes native zero-Python `psionic-zealot-gate-serve` `/v1/zealot/cartridge` endpoints
 * backed by frozen `zealot-base-96m-q8-v1` + #authority-admitted `ZCT1` surgical L04..L14 LoRAs.
 * Always fails open to deterministic fallbacks when the daemon or cartridge bank is absent;
 * never downgrades Layer-1 deterministic safety/egress walls.
 */
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import {
  listZealotCartridges,
  requestZealotCartridge,
  type DecisionEndpoint,
  type ZealotCartridgeListResponse,
  type ZealotCartridgeResponse
} from "@openagentsinc/agent/providers/systemOneDecision.ts"

export type ZealotRouteLabel = "FAST_LOCAL" | "MEDIUM_EDIT" | "DEEP_FRONTIER"

export interface ZealotRouteCartridgeResult {
  readonly cartridge: string
  readonly label: ZealotRouteLabel
  readonly confidence: number
  readonly probabilities: Readonly<Record<string, number>>
  readonly latencyMs: number
  readonly superposedCount: number
}

export interface MetaAttnCompressionResult {
  readonly compressedText: string
  readonly keptLines: number
  readonly omittedLines: number
  readonly totalLines: number
  readonly reductionRatio: number
  readonly usedCartridge: boolean
  readonly latencyMs: number
}

export interface EvidenceRankedCandidate<T> {
  readonly item: T
  readonly index: number
  readonly score: number
  readonly logit: number
}

export interface FlagSecLineFinding {
  readonly index: number
  readonly line: string
  readonly label: string
  readonly confidence: number
}

export interface CartridgeCallOptions {
  readonly timeoutMs?: number | undefined
  readonly superpose?: boolean | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export const queryMountedZealotCartridges = (
  endpoint: DecisionEndpoint | undefined,
  options: {
    readonly timeoutMs?: number | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<Option.Option<ZealotCartridgeListResponse>> => {
  if (!endpoint) return Effect.succeed(Option.none())
  return listZealotCartridges(endpoint, options).pipe(Effect.option)
}

export const routeWithZealotCartridge = (
  endpoint: DecisionEndpoint | undefined,
  userPrompt: string,
  options: CartridgeCallOptions = {}
): Effect.Effect<Option.Option<ZealotRouteCartridgeResult>> =>
  Effect.gen(function* () {
    if (!endpoint || userPrompt.trim().length === 0) {
      return Option.none()
    }
    const resOpt = yield* requestZealotCartridge(
      endpoint,
      {
        cartridge: "route",
        text: userPrompt.slice(0, 2_000),
        superpose: options.superpose
      },
      {
        timeoutMs: options.timeoutMs ?? 600,
        fetchImpl: options.fetchImpl
      }
    ).pipe(Effect.option)

    if (Option.isNone(resOpt)) return Option.none()
    const res: ZealotCartridgeResponse = resOpt.value
    const rawLabel = res.label
    if (
      rawLabel !== "FAST_LOCAL" &&
      rawLabel !== "MEDIUM_EDIT" &&
      rawLabel !== "DEEP_FRONTIER"
    ) {
      return Option.none()
    }
    return Option.some({
      cartridge: res.cartridge,
      label: rawLabel,
      confidence: res.confidence ?? 0,
      probabilities: res.probabilities ?? {},
      latencyMs: res.latency_ms,
      superposedCount: res.superposed_count
    })
  })

/**
 * Compress noisy tool/test output lines using `oa.zealot.meta-attn.v2` (`OMIT`, `SUMMARIZE`,
 * `KEEP_HEADER`, `VERBATIM`). Preserves exact error lines and stack traces while collapsing
 * passing test noise. Falls back cleanly to raw input when the daemon or cartridge is offline.
 */
export const compressOutputWithMetaAttn = (
  endpoint: DecisionEndpoint | undefined,
  input: {
    readonly query: string
    readonly text: string
    readonly maxLines?: number | undefined
  },
  options: CartridgeCallOptions = {}
): Effect.Effect<MetaAttnCompressionResult> =>
  Effect.gen(function* () {
    const rawLines = input.text.split(/\r?\n/)
    const maxLines = Math.min(Math.max(input.maxLines ?? 120, 1), 128)
    if (!endpoint || rawLines.length <= 4) {
      return {
        compressedText: input.text,
        keptLines: rawLines.length,
        omittedLines: 0,
        totalLines: rawLines.length,
        reductionRatio: 0,
        usedCartridge: false,
        latencyMs: 0
      }
    }

    const slice = rawLines.slice(0, maxLines)
    const resOpt = yield* requestZealotCartridge(
      endpoint,
      {
        cartridge: "meta-attn",
        query: input.query.slice(0, 512),
        lines: slice,
        superpose: options.superpose
      },
      {
        timeoutMs: options.timeoutMs ?? 1_200,
        fetchImpl: options.fetchImpl
      }
    ).pipe(Effect.option)

    if (Option.isNone(resOpt) || !resOpt.value.lines || resOpt.value.lines.length === 0) {
      return {
        compressedText: input.text,
        keptLines: rawLines.length,
        omittedLines: 0,
        totalLines: rawLines.length,
        reductionRatio: 0,
        usedCartridge: false,
        latencyMs: 0
      }
    }

    const verdicts = resOpt.value.lines
    const out: Array<string> = []
    let omitted = 0
    let omittedRun = 0
    const flushOmitted = (): void => {
      if (omittedRun > 0) {
        out.push(`... (${omittedRun} low-signal line${omittedRun === 1 ? "" : "s"} omitted by Zealot-MetaAttn) ...`)
        omittedRun = 0
      }
    }

    for (let i = 0; i < slice.length; i++) {
      const verdict = verdicts[i]?.label ?? "VERBATIM"
      if (verdict === "OMIT") {
        omitted++
        omittedRun++
      } else if (verdict === "SUMMARIZE") {
        omitted++
        omittedRun++
      } else {
        flushOmitted()
        out.push(slice[i] ?? "")
      }
    }
    flushOmitted()

    if (rawLines.length > maxLines) {
      for (let i = maxLines; i < rawLines.length; i++) {
        out.push(rawLines[i] ?? "")
      }
    }

    const kept = rawLines.length - omitted
    const compressedText = out.join("\n")
    const reductionRatio =
      input.text.length > 0
        ? Math.max(0, 1 - compressedText.length / input.text.length)
        : 0

    return {
      compressedText,
      keptLines: kept,
      omittedLines: omitted,
      totalLines: rawLines.length,
      reductionRatio,
      usedCartridge: true,
      latencyMs: resOpt.value.latency_ms
    }
  })

/**
 * Rank candidate file/symbol excerpts against an engineering query using `oa.zealot.evidence.v2`
 * (`cand_binary` disjoint `<|cand|>` KV-shared attention pass).
 */
export const rankEvidenceWithZealotCartridge = <T>(
  endpoint: DecisionEndpoint | undefined,
  query: string,
  items: ReadonlyArray<T>,
  formatCandidate: (item: T) => string,
  options: {
    readonly timeoutMs?: number | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<Option.Option<ReadonlyArray<EvidenceRankedCandidate<T>>>> =>
  Effect.gen(function* () {
    if (!endpoint || items.length === 0 || query.trim().length === 0) {
      return Option.none()
    }
    const capped = items.slice(0, 64)
    const candidates = capped.map((item) => formatCandidate(item).slice(0, 800))
    const resOpt = yield* requestZealotCartridge(
      endpoint,
      {
        cartridge: "evidence",
        query: query.slice(0, 768),
        candidates
      },
      {
        timeoutMs: options.timeoutMs ?? 1_500,
        fetchImpl: options.fetchImpl
      }
    ).pipe(Effect.option)

    if (Option.isNone(resOpt) || !resOpt.value.scores || resOpt.value.scores.length === 0) {
      return Option.none()
    }

    const byIdx = new Map(resOpt.value.scores.map((s) => [s.index, s]))
    const rankedOrder =
      resOpt.value.ranked_indices && resOpt.value.ranked_indices.length > 0
        ? resOpt.value.ranked_indices
        : resOpt.value.scores.map((s) => s.index)

    const ranked: Array<EvidenceRankedCandidate<T>> = []
    for (const idx of rankedOrder) {
      const item = capped[idx]
      const sc = byIdx.get(idx)
      if (item !== undefined && sc) {
        ranked.push({
          item,
          index: idx,
          score: sc.score,
          logit: sc.logit
        })
      }
    }
    return ranked.length > 0 ? Option.some(ranked) : Option.none()
  })

export interface ZealotActionSlotScore {
  readonly action: string
  readonly index: number
  readonly score: number
  readonly logit: number
}

export interface ZealotActionCartridgeResult {
  readonly cartridge: string
  readonly scores: ReadonlyArray<ZealotActionSlotScore>
  readonly latencyMs: number
  readonly superposedCount: number
}

export const ZEALOT_ACTION_ANSWER_CANDIDATE =
  "ANSWER — Synthesize final grounded answer directly from existing evidence (no more tool calls)" as const

/**
 * Score Slot 0 (`ANSWER`) + Slots `1..K` (`<tool_name>: <compact desc>`) via
 * `oa.zealot.action.v1` (`cand_binary` disjoint `<|cand|>` KV-shared attention pass).
 * Returns `Option.none()` cleanly when the daemon or `oa.zealot.action.v1` is not mounted.
 */
export const scoreActionGateWithZealotCartridge = (
  endpoint: DecisionEndpoint | undefined,
  stateQuery: string,
  tools: ReadonlyArray<{ readonly name: string; readonly description: string }>,
  options: CartridgeCallOptions = {}
): Effect.Effect<Option.Option<ZealotActionCartridgeResult>> =>
  Effect.gen(function* () {
    if (!endpoint || tools.length === 0 || stateQuery.trim().length === 0) {
      return Option.none()
    }
    const cappedTools = tools.slice(0, 63)
    const actionNames: ReadonlyArray<string> = ["ANSWER", ...cappedTools.map((t) => t.name)]
    const candidates: ReadonlyArray<string> = [
      ZEALOT_ACTION_ANSWER_CANDIDATE,
      ...cappedTools.map((t) => {
        const firstLine = t.description.split(/\r?\n/)[0]?.trim() ?? t.description.trim()
        return `${t.name}: ${firstLine}`.slice(0, 220)
      })
    ]
    const resOpt = yield* requestZealotCartridge(
      endpoint,
      {
        cartridge: "oa.zealot.action.v1",
        query: stateQuery.slice(0, 768),
        candidates,
        superpose: options.superpose
      },
      {
        timeoutMs: options.timeoutMs ?? 600,
        fetchImpl: options.fetchImpl
      }
    ).pipe(Effect.option)

    if (Option.isNone(resOpt) || !resOpt.value.scores || resOpt.value.scores.length === 0) {
      return Option.none()
    }

    const byIdx = new Map(resOpt.value.scores.map((s) => [s.index, s]))
    const order =
      resOpt.value.ranked_indices && resOpt.value.ranked_indices.length > 0
        ? resOpt.value.ranked_indices
        : resOpt.value.scores.map((s) => s.index)

    const scores: Array<ZealotActionSlotScore> = []
    for (const idx of order) {
      const action = actionNames[idx]
      const sc = byIdx.get(idx)
      if (action !== undefined && sc) {
        scores.push({
          action,
          index: idx,
          score: sc.score,
          logit: sc.logit
        })
      }
    }
    if (scores.length === 0) return Option.none()
    return Option.some({
      cartridge: resOpt.value.cartridge,
      scores,
      latencyMs: resOpt.value.latency_ms,
      superposedCount: resOpt.value.superposed_count
    })
  })

/**
 * Audit authored source diff lines with `oa.zealot.flag-sec.v2` (`line_7class`).
 * Complementary defense-in-depth alongside Layer-1 regex and Zealot-Gate runtime boundaries.
 */
export const auditDiffLinesWithFlagSec = (
  endpoint: DecisionEndpoint | undefined,
  lines: ReadonlyArray<string>,
  options: CartridgeCallOptions & {
    readonly minConfidence?: number | undefined
  } = {}
): Effect.Effect<Option.Option<ReadonlyArray<FlagSecLineFinding>>> =>
  Effect.gen(function* () {
    if (!endpoint || lines.length === 0) return Option.none()
    const capped = lines.slice(0, 128)
    const resOpt = yield* requestZealotCartridge(
      endpoint,
      {
        cartridge: "flag-sec",
        lines: capped,
        superpose: options.superpose
      },
      {
        timeoutMs: options.timeoutMs ?? 1_200,
        fetchImpl: options.fetchImpl
      }
    ).pipe(Effect.option)

    if (Option.isNone(resOpt) || !resOpt.value.lines) return Option.none()
    const minConf = options.minConfidence ?? 0.5
    const findings: Array<FlagSecLineFinding> = []
    for (const lr of resOpt.value.lines) {
      if (lr.label !== "CLEAN" && lr.confidence >= minConf) {
        findings.push({
          index: lr.index,
          line: capped[lr.index] ?? "",
          label: lr.label,
          confidence: lr.confidence
        })
      }
    }
    return Option.some(findings)
  })
