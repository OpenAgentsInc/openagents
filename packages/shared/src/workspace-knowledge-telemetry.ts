/**
 * Shared types, `#authority` policy mirror (`runtime/cloud/workspace-knowledge-telemetry-policy.coax`),
 * canonical `/workspace | /shared | /private` path parser, and associative 24-bin log2 latency
 * histogram math for Foundation 9 (#14496).
 */

export type KnowledgeRootKind = "workspace" | "shared" | "private"
export type TelemetryHopKind =
  | "http"
  | "action_bus"
  | "workflow"
  | "function"
  | "machine"
  | "database"
export type TelemetryStatusClass = "ok_2xx_3xx" | "client_4xx" | "server_5xx"

export const FILE_MAX_LEASE_TTL_SEC = 1_740
export const FILE_MAX_INLINE_BYTES = 5_242_880
export const TELEMETRY_BIN_COUNT = 24
export const TELEMETRY_BUCKET_WINDOW_MS = 5 * 60_000

export interface ParsedKnowledgePath {
  readonly rootKind: KnowledgeRootKind
  readonly canonicalPath: string
  readonly ownerAccountId: string | null
  readonly relativePath: string
}

export const parseKnowledgePath = (
  rawPath: string
):
  | { readonly ok: true; readonly value: ParsedKnowledgePath }
  | { readonly ok: false; readonly reason: string } => {
  const trimmed = rawPath.trim()
  if (!trimmed.startsWith("/")) {
    return {
      ok: false,
      reason: "Knowledge path must start with /workspace/, /shared/, or /private/users/<accountId>/."
    }
  }
  if (trimmed.includes("\0") || trimmed.includes("\\")) {
    return { ok: false, reason: "Knowledge path contains forbidden characters." }
  }
  const segments = trimmed.split("/").filter((s) => s.length > 0 && s !== ".")
  for (const seg of segments) {
    if (seg === "..") {
      return { ok: false, reason: "Knowledge path must not contain '..' segments." }
    }
  }
  if (segments.length === 0) {
    return { ok: false, reason: "Knowledge path must specify a root." }
  }

  const root = segments[0]!
  if (root === "workspace" || root === "shared") {
    if (segments.length < 2) {
      return { ok: false, reason: `Path under /${root}/ must target a file or folder.` }
    }
    const rel = segments.slice(1).join("/")
    return {
      ok: true,
      value: {
        rootKind: root,
        canonicalPath: `/${root}/${rel}`,
        ownerAccountId: null,
        relativePath: rel
      }
    }
  }
  if (root === "private") {
    if (segments[1] !== "users" || !segments[2] || segments.length < 4) {
      return {
        ok: false,
        reason: "Private path must follow /private/users/<accountId>/<path>."
      }
    }
    const ownerAccountId = segments[2]
    const rel = segments.slice(3).join("/")
    return {
      ok: true,
      value: {
        rootKind: "private",
        canonicalPath: `/private/users/${ownerAccountId}/${rel}`,
        ownerAccountId,
        relativePath: rel
      }
    }
  }

  return {
    ok: false,
    reason: `Unsupported knowledge root '/${root}'. Expected /workspace, /shared, or /private/users/<id>.`
  }
}

export const admitFileAccess = (params: {
  readonly rootKind: KnowledgeRootKind
  readonly isOwner: boolean
  readonly isProtected: boolean
}): "ok" | "hidden_404" => {
  if (params.rootKind === "private") {
    return params.isOwner ? "ok" : "hidden_404"
  }
  if (params.isProtected && !params.isOwner) {
    return "hidden_404"
  }
  return "ok"
}

export const admitFileLeaseTtl = (ttlSec: number): boolean =>
  Number.isInteger(ttlSec) && ttlSec >= 1 && ttlSec <= FILE_MAX_LEASE_TTL_SEC

export const admitFileWriteLease = (params: {
  readonly hasActiveLease: boolean
  readonly leaseExpired: boolean
  readonly callerHoldsLease: boolean
  readonly byteLen: number
}): "ok" | "lease_held" | "too_large" => {
  if (!Number.isInteger(params.byteLen) || params.byteLen < 0 || params.byteLen > FILE_MAX_INLINE_BYTES) {
    return "too_large"
  }
  if (params.hasActiveLease && !params.leaseExpired && !params.callerHoldsLease) {
    return "lease_held"
  }
  return "ok"
}

export const classifyTelemetryStatus = (httpStatus: number): TelemetryStatusClass => {
  if (httpStatus >= 100 && httpStatus <= 399) return "ok_2xx_3xx"
  if (httpStatus >= 400 && httpStatus <= 499) return "client_4xx"
  return "server_5xx"
}

export const computeTelemetryLatencyBin = (durationMs: number): number => {
  const clean = Math.trunc(durationMs)
  if (clean <= 1) return 0
  let bin = 1
  let bound = 2
  while (bin < TELEMETRY_BIN_COUNT - 1 && clean > bound) {
    bound *= 2
    bin += 1
  }
  return bin
}

export const telemetryBinUpperBoundMs = (bin: number): number => {
  const clamped = Math.max(0, Math.min(TELEMETRY_BIN_COUNT - 1, Math.trunc(bin)))
  if (clamped === 0) return 1
  return 2 ** clamped
}

export interface HistogramBucketSlice {
  readonly binsOk: ReadonlyArray<number>
  readonly bins4xx: ReadonlyArray<number>
  readonly bins5xx: ReadonlyArray<number>
  readonly maxDurationMs: number
}

export interface MergedHistogramSummary {
  readonly total_count: number
  readonly count_ok: number
  readonly count_4xx: number
  readonly count_5xx: number
  readonly rate_4xx_bps: number
  readonly rate_5xx_bps: number
  readonly p50_ms: number
  readonly p90_ms: number
  readonly p95_ms: number
  readonly max_duration_ms: number
  readonly bins: ReadonlyArray<{
    readonly bin: number
    readonly upper_bound_ms: number
    readonly ok: number
    readonly client_4xx: number
    readonly server_5xx: number
    readonly total: number
  }>
}

export const makeEmpty24Bins = (): Array<number> =>
  Array.from({ length: TELEMETRY_BIN_COUNT }, () => 0)

export const estimateQuantileFromBins = (
  totalsByBin: ReadonlyArray<number>,
  totalCount: number,
  quantile: number
): number => {
  if (totalCount <= 0) return 0
  const targetRank = Math.max(1, Math.ceil(totalCount * quantile))
  let cumulative = 0
  for (let i = 0; i < TELEMETRY_BIN_COUNT; i += 1) {
    cumulative += totalsByBin[i] ?? 0
    if (cumulative >= targetRank) {
      return telemetryBinUpperBoundMs(i)
    }
  }
  return telemetryBinUpperBoundMs(TELEMETRY_BIN_COUNT - 1)
}

export const mergeHistogramSlices = (
  slices: ReadonlyArray<HistogramBucketSlice>
): MergedHistogramSummary => {
  const ok = makeEmpty24Bins()
  const c4 = makeEmpty24Bins()
  const s5 = makeEmpty24Bins()
  const combined = makeEmpty24Bins()
  let countOk = 0
  let count4xx = 0
  let count5xx = 0
  let maxDurationMs = 0

  for (const slice of slices) {
    if (slice.maxDurationMs > maxDurationMs) maxDurationMs = slice.maxDurationMs
    for (let i = 0; i < TELEMETRY_BIN_COUNT; i += 1) {
      const vOk = slice.binsOk[i] ?? 0
      const v4 = slice.bins4xx[i] ?? 0
      const v5 = slice.bins5xx[i] ?? 0
      ok[i]! += vOk
      c4[i]! += v4
      s5[i]! += v5
      combined[i]! += vOk + v4 + v5
      countOk += vOk
      count4xx += v4
      count5xx += v5
    }
  }

  const totalCount = countOk + count4xx + count5xx
  const rate4xxBps = totalCount > 0 ? Math.round((count4xx * 10_000) / totalCount) : 0
  const rate5xxBps = totalCount > 0 ? Math.round((count5xx * 10_000) / totalCount) : 0

  const bins = Array.from({ length: TELEMETRY_BIN_COUNT }, (_, idx) => ({
    bin: idx,
    upper_bound_ms: telemetryBinUpperBoundMs(idx),
    ok: ok[idx]!,
    client_4xx: c4[idx]!,
    server_5xx: s5[idx]!,
    total: combined[idx]!
  }))

  return {
    total_count: totalCount,
    count_ok: countOk,
    count_4xx: count4xx,
    count_5xx: count5xx,
    rate_4xx_bps: rate4xxBps,
    rate_5xx_bps: rate5xxBps,
    p50_ms: estimateQuantileFromBins(combined, totalCount, 0.5),
    p90_ms: estimateQuantileFromBins(combined, totalCount, 0.9),
    p95_ms: estimateQuantileFromBins(combined, totalCount, 0.95),
    max_duration_ms: maxDurationMs,
    bins
  }
}
