/**
 * Provider-Agnostic Embeddings, Cosine Similarity & `pgvector` SQL Helpers
 * (`@openagentsinc/server-core/ai/vector`).
 *
 * Pure Effect v4 module — zero `node:*` imports.
 */
import { Duration, Effect, Option } from "effect"
import { normalizeProviderUsage } from "./agent.js"
import {
  buildOutboundProviderTimeoutSignal,
  EffuseAiError,
  EffuseAiProvider,
  OPENAGENTS_API_V1_BASE,
  validateEffuseAiEndpointGovernance
} from "./loop.js"

export const DEFAULT_EMBEDDING_DIMENSIONS = 64 as const
export const DEFAULT_EMBEDDING_MODEL = "effuse-embed-v1" as const

export interface EmbedOptions {
  readonly model?: string | undefined
  readonly provider?: string | undefined
  readonly dimensions?: number | undefined
  readonly apiBaseUrl?: string | undefined
  readonly allowLocalLoopbackCloud?: boolean | undefined
  readonly getBearerToken?: (() => string | null | undefined) | undefined
  readonly getCloudBearerToken?: (() => string | null | undefined) | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly signal?: AbortSignal | undefined
  readonly localFallback?: boolean | undefined
}

export interface EmbedBatchResult {
  readonly provider: string
  readonly model: string
  readonly vectors: ReadonlyArray<ReadonlyArray<number>>
  readonly inputTokens: number
  readonly rawUsage: Readonly<Record<string, unknown>>
}

/**
 * Deterministic L2-normalized signed feature-hashing embedding for offline/test lexical similarity.
 */
export function computeDeterministicLocalEmbedding(
  text: string,
  dimensions: number = DEFAULT_EMBEDDING_DIMENSIONS
): ReadonlyArray<number> {
  const dim = Math.max(8, Math.min(4_096, Math.trunc(dimensions)))
  const raw = new Float64Array(dim)
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9_./-]+/)
    .filter((w) => w.length > 0)

  if (tokens.length === 0) {
    raw[0] = 1
    return Array.from(raw)
  }

  for (const tok of tokens) {
    let h1 = 0x811c9dc5
    let h2 = 0x9e3779b9
    for (let i = 0; i < tok.length; i++) {
      const ch = tok.charCodeAt(i)
      h1 ^= ch
      h1 = Math.imul(h1, 0x01000193) >>> 0
      h2 ^= ch + i
      h2 = Math.imul(h2, 0x85ebca6b) >>> 0
    }
    const bucket = h1 % dim
    const sign = (h2 & 1) === 0 ? 1 : -1
    raw[bucket] = (raw[bucket] ?? 0) + sign
    if (tok.length >= 4) {
      for (let g = 0; g <= tok.length - 3; g++) {
        const tri =
          ((tok.charCodeAt(g) * 31 + tok.charCodeAt(g + 1)) * 31 + tok.charCodeAt(g + 2)) >>> 0
        const triBucket = tri % dim
        raw[triBucket] = (raw[triBucket] ?? 0) + 0.35 * sign
      }
    }
  }

  let normSq = 0
  for (let i = 0; i < dim; i++) {
    const v = raw[i]!
    normSq += v * v
  }
  const norm = Math.sqrt(normSq) || 1
  const out = new Array<number>(dim)
  for (let i = 0; i < dim; i++) {
    out[i] = raw[i]! / norm
  }
  return out
}

export function cosineSimilarity(a: ReadonlyArray<number>, b: ReadonlyArray<number>): number {
  if (a.length === 0 || a.length !== b.length) {
    throw new RangeError(
      `cosineSimilarity requires non-empty equal-length vectors (got ${a.length} and ${b.length}).`
    )
  }
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    const va = a[i]!
    const vb = b[i]!
    dot += va * vb
    normA += va * va
    normB += vb * vb
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB)
  if (denom === 0 || !Number.isFinite(denom)) {
    return 0
  }
  return Math.max(-1, Math.min(1, dot / denom))
}

/**
 * Generates parameterized PostgreSQL `pgvector` cosine distance SQL fragment and serialized vector literal.
 */
export function pgVectorCosineDistanceSql(
  qualifiedColumn: string,
  vector: ReadonlyArray<number>
): {
  readonly distanceExprSql: string
  readonly similarityExprSql: string
  readonly vectorParamLiteral: string
} {
  if (!/^[A-Za-z0-9_."]+$/.test(qualifiedColumn)) {
    throw new Error(`Unsafe SQL identifier in pgVectorCosineDistanceSql: "${qualifiedColumn}"`)
  }
  const vectorParamLiteral = `[${vector.map((n) => (Number.isFinite(n) ? String(n) : "0")).join(",")}]`
  return {
    distanceExprSql: `(${qualifiedColumn} <=> ?::vector)`,
    similarityExprSql: `(1 - (${qualifiedColumn} <=> ?::vector))`,
    vectorParamLiteral
  }
}

export const embedTexts = Effect.fn("EffuseAi.embedTexts")(function* (
  texts: ReadonlyArray<string>,
  options: EmbedOptions = {}
) {
  const model = options.model ?? DEFAULT_EMBEDDING_MODEL
  const apiBaseUrl = (options.apiBaseUrl ?? OPENAGENTS_API_V1_BASE).trim()
  const allowLocalLoopbackCloud = options.allowLocalLoopbackCloud ?? false
  const dimensions = options.dimensions ?? DEFAULT_EMBEDDING_DIMENSIONS

  yield* validateEffuseAiEndpointGovernance({
    model,
    apiBaseUrl,
    allowLocalLoopbackCloud,
    env: options.env
  })

  if (texts.length === 0) {
    return {
      provider: options.provider ?? "local",
      model,
      vectors: [],
      inputTokens: 0,
      rawUsage: { input_tokens: 0 }
    } satisfies EmbedBatchResult
  }

  const providerOpt = yield* Effect.serviceOption(EffuseAiProvider)
  if (Option.isSome(providerOpt) && providerOpt.value.embedBatch) {
    const scripted = yield* providerOpt.value.embedBatch({
      texts,
      model,
      provider: options.provider,
      apiBaseUrl,
      allowLocalLoopbackCloud,
      timeoutMs: options.timeoutMs,
      signal: options.signal
    })
    return {
      provider: scripted.provider,
      model: scripted.model,
      vectors: scripted.vectors,
      inputTokens: scripted.inputTokens,
      rawUsage: scripted.rawUsage
    } satisfies EmbedBatchResult
  }

  const token = (options.getBearerToken?.() ?? options.getCloudBearerToken?.())?.trim()
  if (!token) {
    if (options.localFallback !== false && !model.toLowerCase().startsWith("google/")) {
      const vectors = texts.map((t) => computeDeterministicLocalEmbedding(t, dimensions))
      const approxTokens = texts.reduce((acc, t) => acc + Math.max(1, Math.ceil(t.length / 4)), 0)
      return {
        provider: options.provider ?? "local",
        model,
        vectors,
        inputTokens: approxTokens,
        rawUsage: { input_tokens: approxTokens, provider: "local" }
      } satisfies EmbedBatchResult
    }
    return yield* new EffuseAiError({
      code: "auth_missing",
      status: 401,
      message: `Bearer auth token is required for embeddings via ${apiBaseUrl}.`
    })
  }

  const endpoint = `${apiBaseUrl.replace(/\/+$/, "")}/embeddings`
  const doFetch = options.fetchImpl ?? globalThis.fetch
  const { signal: outboundSignal, effectiveTimeoutMs } = buildOutboundProviderTimeoutSignal({
    timeoutMs: options.timeoutMs,
    signal: options.signal
  })

  const fetchCall = Effect.tryPromise({
    try: () =>
      doFetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          model,
          input: texts,
          ...(options.dimensions !== undefined ? { dimensions: options.dimensions } : {})
        }),
        ...(outboundSignal !== undefined ? { signal: outboundSignal } : {})
      }),
    catch: (cause) =>
      new EffuseAiError({
        code: "provider_http_error",
        message: `Embedding request failed for ${endpoint}`,
        cause
      })
  })

  const response =
    effectiveTimeoutMs !== undefined
      ? yield* Effect.gen(function* () {
          const timed = yield* Effect.timeoutOption(fetchCall, Duration.millis(effectiveTimeoutMs))
          if (Option.isNone(timed)) {
            return yield* new EffuseAiError({
              code: "provider_timeout",
              message: `Embedding HTTP call exceeded timeoutMs=${effectiveTimeoutMs}ms (${endpoint}).`
            })
          }
          return timed.value
        })
      : yield* fetchCall

  if (!response.ok) {
    return yield* new EffuseAiError({
      code: "provider_http_error",
      status: response.status,
      message: `Embeddings endpoint HTTP ${response.status} from ${endpoint}`
    })
  }

  const body = yield* Effect.tryPromise({
    try: () => response.json() as Promise<Record<string, unknown>>,
    catch: (cause) =>
      new EffuseAiError({
        code: "provider_invalid_json",
        message: `Invalid JSON from ${endpoint}`,
        cause
      })
  })

  const dataArr = Array.isArray(body["data"]) ? body["data"] : []
  const vectors: Array<ReadonlyArray<number>> = dataArr.map((entry) => {
    if (
      typeof entry === "object" &&
      entry !== null &&
      Array.isArray((entry as Record<string, unknown>)["embedding"])
    ) {
      return ((entry as Record<string, unknown>)["embedding"] as ReadonlyArray<unknown>).map((n) =>
        typeof n === "number" && Number.isFinite(n) ? n : 0
      )
    }
    return []
  })
  const usage = normalizeProviderUsage(body["usage"])

  return {
    provider: options.provider ?? "http",
    model,
    vectors,
    inputTokens: usage.inputTokens,
    rawUsage: usage.rawUsage
  } satisfies EmbedBatchResult
})

export const embed = embedTexts

export const embedQuery = Effect.fn("EffuseAi.embedQuery")(function* (
  text: string,
  options: EmbedOptions = {}
) {
  const batch = yield* embedTexts([text], options)
  return batch.vectors[0] ?? computeDeterministicLocalEmbedding(text, options.dimensions)
})

export interface RankedVectorItem<T> {
  readonly item: T
  readonly score: number
  readonly distance: number
}

export interface RankVectorSimilarOptions<T> {
  readonly getVector?: ((item: T) => ReadonlyArray<number>) | undefined
  readonly getText?: ((item: T) => string) | undefined
  readonly limit?: number | undefined
  readonly minSimilarity?: number | undefined
  readonly embedOptions?: EmbedOptions | undefined
}

export const rankVectorSimilarTo = Effect.fn("EffuseAi.rankVectorSimilarTo")(function* <T>(
  items: ReadonlyArray<T>,
  queryOrVector: string | ReadonlyArray<number>,
  options: RankVectorSimilarOptions<T>
) {
  if (items.length === 0) {
    return []
  }
  const queryVector =
    typeof queryOrVector === "string"
      ? yield* embedQuery(queryOrVector, options.embedOptions)
      : queryOrVector

  let itemVectors: ReadonlyArray<ReadonlyArray<number>>
  if (options.getVector) {
    itemVectors = items.map((item) => options.getVector!(item))
  } else if (options.getText) {
    const batch = yield* embedTexts(
      items.map((item) => options.getText!(item)),
      options.embedOptions
    )
    itemVectors = batch.vectors
  } else {
    return yield* new EffuseAiError({
      code: "invalid_configuration",
      message: "rankVectorSimilarTo requires either getVector or getText."
    })
  }

  const minSim = options.minSimilarity ?? -1
  const ranked: Array<RankedVectorItem<T>> = []
  for (let i = 0; i < items.length; i++) {
    const vec = itemVectors[i]
    if (!vec || vec.length !== queryVector.length) continue
    const score = cosineSimilarity(queryVector, vec)
    if (score >= minSim) {
      ranked.push({
        item: items[i]!,
        score,
        distance: 1 - score
      })
    }
  }
  ranked.sort((a, b) => b.score - a.score)
  if (options.limit !== undefined && options.limit >= 0) {
    return ranked.slice(0, Math.trunc(options.limit))
  }
  return ranked
})

export interface VectorQueryableLike<Builder> {
  readonly whereVectorSimilarTo: (
    column: string,
    vector: ReadonlyArray<number>,
    options?: { readonly minSimilarity?: number | undefined; readonly limit?: number | undefined }
  ) => Builder
}

export function whereVectorSimilarTo<Builder extends VectorQueryableLike<Builder>>(
  queryBuilder: Builder,
  column: string,
  vector: ReadonlyArray<number>,
  options?: { readonly minSimilarity?: number | undefined; readonly limit?: number | undefined }
): Builder
export function whereVectorSimilarTo<T>(
  items: ReadonlyArray<T>,
  queryOrVector: string | ReadonlyArray<number>,
  options: RankVectorSimilarOptions<T>
): Effect.Effect<ReadonlyArray<RankedVectorItem<T>>, EffuseAiError>
export function whereVectorSimilarTo(
  first: unknown,
  second: unknown,
  third?: unknown,
  fourth?: unknown
): unknown {
  if (
    typeof first === "object" &&
    first !== null &&
    !Array.isArray(first) &&
    "whereVectorSimilarTo" in first &&
    typeof (first as { readonly whereVectorSimilarTo?: unknown }).whereVectorSimilarTo === "function"
  ) {
    return (first as VectorQueryableLike<unknown>).whereVectorSimilarTo(
      String(second),
      third as ReadonlyArray<number>,
      fourth as { readonly minSimilarity?: number | undefined; readonly limit?: number | undefined }
    )
  }
  return rankVectorSimilarTo(
    first as ReadonlyArray<unknown>,
    second as string | ReadonlyArray<number>,
    third as RankVectorSimilarOptions<unknown>
  )
}

export const Vector = {
  cosineSimilarity,
  pgVectorCosineDistanceSql,
  computeDeterministicLocalEmbedding,
  embedTexts,
  embed,
  embedQuery,
  rankVectorSimilarTo,
  whereVectorSimilarTo
} as const
