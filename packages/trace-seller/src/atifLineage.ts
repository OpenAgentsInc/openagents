/**
 * Upstream `ATIF-v2.0` (`kind:3198`) Lineage & `PLG-06` Distilled Plugin Royalty Wiring
 * (`#15126` Lane 1, `SPEC.md` §2.7).
 *
 * Enforces:
 *   - `secret-scrub` Wasm + `ExposureLedger` (`ZLR1`) `422` fail-closed gate (`0` leaks).
 *   - `10–1,250 sats` per trace (`10–1,000` base * `1.25x` `CC-BY-4.0` public visibility bonus).
 *   - Automatic `PluginDependencyRef` generation (`role: "atif_trace_contributor"`) for distilled
 *     `PLG-06` plugins (`private` traces never enter public plugin lineage).
 */
import type { PluginDependencyRef } from "@openagentsinc/shared/plugin-vnext.ts"
import { isNonZeroLowerHex64, sha256HexJcs } from "@openagentsinc/shared/plugin-vnext.ts"
import type { TraceVisibility } from "@openagentsinc/shared/trace-broker.ts"

export const ATIF_LINEAGE_NOSTR_KIND = 3198 as const
export const MIN_TRACE_PAYOUT_SATS = 10 as const
export const MAX_PRIVATE_TRACE_PAYOUT_SATS = 1_000 as const
export const MAX_PUBLIC_TRACE_PAYOUT_SATS = 1_250 as const
export const CC_BY_40_PUBLIC_MULTIPLIER_BPS = 12_500 as const

export interface TraceQuoteEvaluationInput {
  readonly baseSats: number
  readonly visibility: TraceVisibility
  readonly secretScrubClean: boolean
  readonly exposureLedgerZlr1Clean: boolean
}

export type TraceQuoteEvaluationResult =
  | {
      readonly ok: true
      readonly httpStatus: 200
      readonly payoutSats: number
      readonly licenseSpdx: "CC-BY-4.0" | "Proprietary-Internal"
      readonly multiplierBps: 10_000 | typeof CC_BY_40_PUBLIC_MULTIPLIER_BPS
    }
  | {
      readonly ok: false
      readonly httpStatus: 422
      readonly code: "secret_scrub_failed" | "exposure_ledger_zlr1_failed"
      readonly payoutSats: 0
    }

export function evaluateTracePayoutQuote(
  input: TraceQuoteEvaluationInput
): TraceQuoteEvaluationResult {
  if (!input.secretScrubClean) {
    return { ok: false, httpStatus: 422, code: "secret_scrub_failed", payoutSats: 0 }
  }
  if (!input.exposureLedgerZlr1Clean) {
    return { ok: false, httpStatus: 422, code: "exposure_ledger_zlr1_failed", payoutSats: 0 }
  }
  const clampedBase = Math.max(
    MIN_TRACE_PAYOUT_SATS,
    Math.min(MAX_PRIVATE_TRACE_PAYOUT_SATS, Math.round(input.baseSats))
  )
  if (input.visibility === "public") {
    const publicSats = Math.min(
      MAX_PUBLIC_TRACE_PAYOUT_SATS,
      Math.round((clampedBase * CC_BY_40_PUBLIC_MULTIPLIER_BPS) / 10_000)
    )
    return {
      ok: true,
      httpStatus: 200,
      payoutSats: publicSats,
      licenseSpdx: "CC-BY-4.0",
      multiplierBps: CC_BY_40_PUBLIC_MULTIPLIER_BPS
    }
  }
  return {
    ok: true,
    httpStatus: 200,
    payoutSats: clampedBase,
    licenseSpdx: "Proprietary-Internal",
    multiplierBps: 10_000
  }
}

export interface Kind3198TraceLineageRecord {
  readonly eventIdHex?: string | undefined
  readonly trajectoryId: string
  readonly stepsDigest: string
  readonly sellerPubkeyHex: string
  readonly visibility: TraceVisibility
  readonly sourceHarness: string
  readonly qualityWeight?: number | undefined
}

export function buildKind3198AtifLineageTags(
  record: Kind3198TraceLineageRecord
): ReadonlyArray<ReadonlyArray<string>> {
  const license = record.visibility === "public" ? "CC-BY-4.0" : "Proprietary-Internal"
  return [
    ["d", record.trajectoryId],
    ["x", record.stepsDigest.toLowerCase()],
    ["p", record.sellerPubkeyHex.toLowerCase()],
    ["harness", record.sourceHarness],
    ["visibility", record.visibility],
    ["license", license],
    ["zlr", "ZLR1"]
  ]
}

const formatKind3198DependencyPluginId = (
  trajectoryId: string,
  releaseDigest: string
): string => {
  const cleaned = trajectoryId
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
  const base = (cleaned.length > 0 ? cleaned.slice(0, 32) : "trace").replace(/-+$/g, "") || "trace"
  return `atif-kind3198/${base}-${releaseDigest.slice(0, 8)}`
}

/**
 * Converts verified `public` (`CC-BY-4.0`) `kind:3198` ATIF trace lineage records into
 * exact `10_000 bps` Hamilton-normalized `PluginDependencyRef[]` for distilled `PLG-06` plugins.
 */
export function buildPlg06UpstreamTraceLineageDeps(
  records: ReadonlyArray<Kind3198TraceLineageRecord>
): ReadonlyArray<PluginDependencyRef> {
  const eligible = records.filter(
    (r) =>
      r.visibility === "public" &&
      isNonZeroLowerHex64(r.sellerPubkeyHex) &&
      isNonZeroLowerHex64(r.stepsDigest)
  )
  if (eligible.length === 0) return []

  const weights = eligible.map((r) =>
    r.qualityWeight !== undefined && Number.isFinite(r.qualityWeight) && r.qualityWeight > 0
      ? Math.round(r.qualityWeight * 1_000)
      : 1_000
  )
  const totalWeight = weights.reduce((a, b) => a + b, 0)
  const floors = weights.map((w) => Math.floor((w * 10_000) / totalWeight))
  let remainder = 10_000 - floors.reduce((a, b) => a + b, 0)
  const order = weights
    .map((w, idx) => ({
      idx,
      rem: (w * 10_000) % totalWeight
    }))
    .sort((a, b) => b.rem - a.rem || a.idx - b.idx)

  for (const item of order) {
    if (remainder <= 0) break
    floors[item.idx] = (floors[item.idx] ?? 0) + 1
    remainder -= 1
  }

  return eligible.map((rec, idx): PluginDependencyRef => {
    const releaseDigest =
      rec.eventIdHex && isNonZeroLowerHex64(rec.eventIdHex)
        ? rec.eventIdHex.toLowerCase()
        : sha256HexJcs({
            kind: ATIF_LINEAGE_NOSTR_KIND,
            trajectoryId: rec.trajectoryId,
            stepsDigest: rec.stepsDigest.toLowerCase()
          })
    return {
      pluginId: formatKind3198DependencyPluginId(rec.trajectoryId, releaseDigest),
      releaseDigest,
      authorPubkey: rec.sellerPubkeyHex.toLowerCase(),
      weightBps: floors[idx]!
    }
  })
}
