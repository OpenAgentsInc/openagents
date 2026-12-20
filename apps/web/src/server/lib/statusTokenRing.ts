/**
 * Zero-dependency leaf rolling 10-second token bucket ring for `/status` (`openagents#14690`).
 *
 * Intentionally imports ONLY `@openagentsinc/shared/*` so any inference route (`directSimpleChat`,
 * `platformV1ChatCompletions`, `inferenceRoutes`, `StatusTelemetryService`) can emit token
 * samples without introducing server circular imports.
 */
import type { MeshComputePlane } from "@openagentsinc/shared/mesh.ts"
import type { StatusModelFamily, StatusSurface } from "@openagentsinc/shared/status.ts"

export const STATUS_TOKEN_BUCKET_MS = 10_000
const MAX_RETAINED_BUCKETS = 360 // 60 minutes of 10s buckets in memory

export interface StatusTokenSampleInput {
  readonly surface: StatusSurface
  readonly modelFamily?: StatusModelFamily | undefined
  readonly plane?: MeshComputePlane | undefined
  readonly prefillTokens: number
  readonly decodeTokens: number
  readonly ttftMs?: number | undefined
  readonly atMs?: number | undefined
}

export interface StatusTokenBucketEntry {
  readonly bucketStartMs: number
  readonly surface: StatusSurface
  readonly modelFamily: StatusModelFamily
  readonly plane: MeshComputePlane
  prefillTokens: number
  decodeTokens: number
  requests: number
  ttftSumMs: number
  ttftCount: number
}

const globalTokenBuckets = new Map<string, StatusTokenBucketEntry>()

const pruneGlobalBuckets = (nowMs: number): void => {
  const cutoff = nowMs - MAX_RETAINED_BUCKETS * STATUS_TOKEN_BUCKET_MS
  if (globalTokenBuckets.size <= MAX_RETAINED_BUCKETS * 8) return
  for (const [key, entry] of globalTokenBuckets) {
    if (entry.bucketStartMs < cutoff) {
      globalTokenBuckets.delete(key)
    }
  }
}

export const recordGlobalStatusTokenSample = (sample: StatusTokenSampleInput): void => {
  const nowMs =
    typeof sample.atMs === "number" && Number.isFinite(sample.atMs) && sample.atMs > 0
      ? sample.atMs
      : Date.now()
  const prefill = Math.max(
    0,
    Math.trunc(Number.isFinite(sample.prefillTokens) ? sample.prefillTokens : 0)
  )
  const decode = Math.max(
    0,
    Math.trunc(Number.isFinite(sample.decodeTokens) ? sample.decodeTokens : 0)
  )
  if (prefill === 0 && decode === 0) return

  const bucketStartMs = Math.floor(nowMs / STATUS_TOKEN_BUCKET_MS) * STATUS_TOKEN_BUCKET_MS
  const modelFamily: StatusModelFamily = sample.modelFamily ?? "qwen4"
  const plane: MeshComputePlane = sample.plane ?? 2
  const key = `${bucketStartMs}:${sample.surface}:${modelFamily}:${plane}`
  const existing = globalTokenBuckets.get(key)
  if (existing) {
    existing.prefillTokens += prefill
    existing.decodeTokens += decode
    existing.requests += 1
    if (typeof sample.ttftMs === "number" && Number.isFinite(sample.ttftMs) && sample.ttftMs >= 0) {
      existing.ttftSumMs += sample.ttftMs
      existing.ttftCount += 1
    }
  } else {
    globalTokenBuckets.set(key, {
      bucketStartMs,
      surface: sample.surface,
      modelFamily,
      plane,
      prefillTokens: prefill,
      decodeTokens: decode,
      requests: 1,
      ttftSumMs:
        typeof sample.ttftMs === "number" && Number.isFinite(sample.ttftMs) && sample.ttftMs >= 0
          ? sample.ttftMs
          : 0,
      ttftCount:
        typeof sample.ttftMs === "number" && Number.isFinite(sample.ttftMs) && sample.ttftMs >= 0
          ? 1
          : 0
    })
  }
  pruneGlobalBuckets(nowMs)
}

export const getGlobalStatusTokenBuckets = (): Iterable<StatusTokenBucketEntry> =>
  globalTokenBuckets.values()

export const inferStatusModelFamily = (rawModel: string | undefined | null): StatusModelFamily => {
  const norm = (rawModel ?? "").trim().toLowerCase()
  if (norm.includes("inkling") && norm.includes("base")) return "inkling2_mini_base"
  if (norm.includes("inkling")) return "inkling2_mini"
  if (norm.includes("glimmer")) return "muse_glimmer"
  if (
    norm.includes("deepseek-v4.1") ||
    norm.includes("deepseek_v41") ||
    norm.includes("psionic-deepseek")
  ) {
    if (norm.includes("uncensored")) return "deepseek_v41_uncensored"
    return norm.includes("maya") ? "deepseek_v41_maya" : "deepseek_v41"
  }
  if (norm.includes("qwen") || norm.includes("psionic")) return "qwen4"
  return "routed_external"
}
