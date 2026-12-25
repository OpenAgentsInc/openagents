/**
 * Embeddings, Vector Similarity & Tier-A `FeZealotQ8` Classification (`@openagentsinc/coalesce/ai/vector`, `#15087`).
 *
 * - `embed(texts, opts)` + `embedQuery(text, opts)`
 * - `cosineSimilarity(a, b)` + `rankVectorSimilarTo(items, queryOrVector, opts)` (auto-embeds plain-text queries!)
 * - `classify(text, labels, opts)` routing `< 5 ms` offline classification through Tier A `FeZealotQ8`
 *   (`PsionicService.selectRoute` / `scoreApprovalGate` / `redact`) when local headroom allows,
 *   or escalating cleanly to Tier B (`PairedHost`) / Tier C (`OpenAgentsCloud` `/api/v1`).
 *
 * Pure isomorphic Effect v4 module — zero `node:*` imports.
 */
import { Duration, Effect, Option } from "effect"
import {
  admitMobileModelLoad,
  MHP_MIB,
  OPENAGENTS_CLOUD_API_V1_BASE,
  type PsionicExecutionTier,
  PsionicService,
  PsionicServiceError,
  type ZealotSelectRouteCandidate
} from "../PsionicService.js"
import { normalizeProviderUsage } from "./agent.js"
import {
  buildOutboundProviderTimeoutSignal,
  PsionicAiError,
  PsionicAiProvider,
  validateAgentCloudGovernance
} from "./loop.js"

export const DEFAULT_EMBEDDING_DIMENSIONS = 64 as const
export const DEFAULT_EMBEDDING_MODEL = "psionic-embed-v1" as const

export interface EmbedOptions {
  readonly model?: string | undefined
  readonly tier?: PsionicExecutionTier | undefined
  readonly dimensions?: number | undefined
  readonly apiBaseUrl?: string | undefined
  readonly allowLocalLoopbackCloud?: boolean | undefined
  readonly getCloudBearerToken?: (() => string | null | undefined) | undefined
  readonly geminiApiKey?: string | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly timeoutMs?: number | undefined
  readonly signal?: AbortSignal | undefined
}

export interface EmbedBatchResult {
  readonly tier: PsionicExecutionTier
  readonly model: string
  readonly vectors: ReadonlyArray<ReadonlyArray<number>>
  readonly inputTokens: number
  readonly rawUsage: Readonly<Record<string, unknown>>
}

/**
 * Deterministic L2-normalized signed feature-hashing embedding (`LocalOnDevice` Tier-A fallback)
 * so lexical/subword semantic similarity works offline in `< 1 ms` with zero network I/O.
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

export const embed = Effect.fn("CoalesceAi.embed")(function* (
  texts: ReadonlyArray<string>,
  options: EmbedOptions = {}
) {
  const model = options.model ?? DEFAULT_EMBEDDING_MODEL
  const apiBaseUrl = (options.apiBaseUrl ?? OPENAGENTS_CLOUD_API_V1_BASE).trim()
  const allowLocalLoopbackCloud = options.allowLocalLoopbackCloud ?? false
  const dimensions = options.dimensions ?? DEFAULT_EMBEDDING_DIMENSIONS

  yield* validateAgentCloudGovernance({
    model,
    tier: options.tier,
    apiBaseUrl,
    allowLocalLoopbackCloud,
    geminiApiKey: options.geminiApiKey,
    env: options.env
  })

  if (texts.length === 0) {
    return {
      tier: options.tier ?? "LocalOnDevice",
      model,
      vectors: [],
      inputTokens: 0,
      rawUsage: { input_tokens: 0 }
    }
  }

  const providerOpt = yield* Effect.serviceOption(PsionicAiProvider)
  if (Option.isSome(providerOpt) && providerOpt.value.embedBatch) {
    const scripted = yield* providerOpt.value.embedBatch({
      texts,
      model,
      tier: options.tier,
      apiBaseUrl,
      allowLocalLoopbackCloud,
      timeoutMs: options.timeoutMs,
      signal: options.signal
    })
    return {
      tier: scripted.tier,
      model: scripted.model,
      vectors: scripted.vectors,
      inputTokens: scripted.inputTokens,
      rawUsage: scripted.rawUsage
    }
  }

  const psionic = yield* PsionicService
  const hw = yield* psionic.hardwareSnapshot
  const localAdmitted =
    hw.gpuSubmissionGateOpen &&
    admitMobileModelLoad({
      availableJetsamBytes: hw.availableJetsamBytes,
      workingSetBytes: hw.workingSetBytes,
      baseDirtyBytes: 32 * MHP_MIB,
      kvBytesPerToken: 4_096,
      requestedCtxTokens: 512,
      thermalState: hw.thermalState
    }).verdict === "admitted"

  const effectiveTier: PsionicExecutionTier =
    options.tier ??
    (model.toLowerCase().startsWith("google/")
      ? "OpenAgentsCloud"
      : localAdmitted
        ? "LocalOnDevice"
        : "OpenAgentsCloud")

  if (effectiveTier === "LocalOnDevice") {
    if (!localAdmitted) {
      return yield* new PsionicServiceError({
        code: hw.thermalState >= 2 ? "thermal_refused" : "headroom_refused",
        tier: "LocalOnDevice",
        message: "LocalOnDevice embedding refused by mobile hardware headroom/thermal policy."
      })
    }
    const vectors = texts.map((t) => computeDeterministicLocalEmbedding(t, dimensions))
    const approxTokens = texts.reduce((acc, t) => acc + Math.max(1, Math.ceil(t.length / 4)), 0)
    return {
      tier: "LocalOnDevice",
      model,
      vectors,
      inputTokens: approxTokens,
      rawUsage: { input_tokens: approxTokens, tier: "LocalOnDevice" }
    }
  }

  // OpenAgentsCloud /api/v1/embeddings path
  yield* validateAgentCloudGovernance({
    model,
    tier: "OpenAgentsCloud",
    apiBaseUrl,
    allowLocalLoopbackCloud,
    geminiApiKey: options.geminiApiKey,
    env: options.env
  })

  const token = options.getCloudBearerToken?.()?.trim()
  if (!token) {
    return yield* new PsionicServiceError({
      code: "cloud_auth_missing",
      tier: "OpenAgentsCloud",
      message: `OpenAgents Cloud Bearer auth is required for embeddings via ${apiBaseUrl}.`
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
      new PsionicServiceError({
        code: "cloud_unreachable",
        tier: "OpenAgentsCloud",
        message: `Embedding request failed for ${endpoint}`,
        cause
      })
  })

  const response =
    effectiveTimeoutMs !== undefined
      ? yield* Effect.gen(function* () {
          const timed = yield* Effect.timeoutOption(fetchCall, Duration.millis(effectiveTimeoutMs))
          if (Option.isNone(timed)) {
            return yield* new PsionicAiError({
              code: "provider_timeout",
              message: `Embedding HTTP call exceeded timeoutMs=${effectiveTimeoutMs}ms (${endpoint}).`
            })
          }
          return timed.value
        })
      : yield* fetchCall

  if (!response.ok) {
    return yield* new PsionicAiError({
      code: "provider_http_error",
      status: response.status,
      message: `Embeddings endpoint HTTP ${response.status} from ${endpoint}`
    })
  }

  const body = yield* Effect.tryPromise({
    try: () => response.json() as Promise<Record<string, unknown>>,
    catch: (cause) =>
      new PsionicAiError({
        code: "provider_invalid_json",
        message: `Invalid JSON from ${endpoint}`,
        cause
      })
  })

  const dataArr = Array.isArray(body["data"]) ? body["data"] : []
  const vectors: Array<ReadonlyArray<number>> = dataArr.map((entry) => {
    if (typeof entry === "object" && entry !== null && Array.isArray((entry as Record<string, unknown>)["embedding"])) {
      return ((entry as Record<string, unknown>)["embedding"] as ReadonlyArray<unknown>).map((n) =>
        typeof n === "number" && Number.isFinite(n) ? n : 0
      )
    }
    return []
  })
  const usage = normalizeProviderUsage(body["usage"])

  return {
    tier: "OpenAgentsCloud",
    model,
    vectors,
    inputTokens: usage.inputTokens,
    rawUsage: usage.rawUsage
  }
})

export const embedQuery = Effect.fn("CoalesceAi.embedQuery")(function* (
  text: string,
  options: EmbedOptions = {}
) {
  const batch = yield* embed([text], options)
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

/**
 * Ranks `items` by cosine similarity against `queryOrVector`, automatically embedding plain-text
 * queries (and item texts when `getVector` is omitted) via `embedQuery` / `embed`.
 */
export const rankVectorSimilarTo = Effect.fn("CoalesceAi.rankVectorSimilarTo")(function* <T>(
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
    const batch = yield* embed(
      items.map((item) => options.getText!(item)),
      options.embedOptions
    )
    itemVectors = batch.vectors
  } else {
    return yield* new PsionicAiError({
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

export type ClassifyLabelSpec<L extends string = string> =
  | L
  | {
      readonly id: L
      readonly label?: string | undefined
      readonly keywords?: ReadonlyArray<string> | undefined
    }

export interface ClassifyOptions {
  readonly preferTier?: PsionicExecutionTier | undefined
  readonly scrubSecretsFirst?: boolean | undefined
  readonly model?: string | undefined
}

export interface ClassifyResult<L extends string = string> {
  readonly label: L
  readonly confidence: number
  readonly scores: ReadonlyArray<{ readonly id: L; readonly score: number }>
  readonly tier: PsionicExecutionTier
  readonly elapsedMs: number
  readonly scrubbedRedactions: number
}

function normalizeLabelSpecs<L extends string>(
  labels: ReadonlyArray<ClassifyLabelSpec<L>>
): ReadonlyArray<ZealotSelectRouteCandidate & { readonly typedId: L }> {
  return labels.map((entry) => {
    if (typeof entry === "string") {
      return {
        id: entry,
        typedId: entry,
        label: entry
      }
    }
    return {
      id: entry.id,
      typedId: entry.id,
      label: entry.label ?? entry.id,
      ...(entry.keywords !== undefined ? { keywords: entry.keywords } : {})
    }
  })
}

/**
 * Classifies `text` across `labels`, routing `< 5 ms` offline classification through Tier A
 * `FeZealotQ8` (`PsionicService.selectRoute` + optional `redact`) whenever local headroom admits,
 * and escalating cleanly to `PairedHost` or `OpenAgentsCloud` when escalated or constrained.
 */
export const classify = Effect.fn("CoalesceAi.classify")(function* <const L extends string>(
  text: string,
  labels: ReadonlyArray<ClassifyLabelSpec<L>>,
  options: ClassifyOptions = {}
) {
  const t0 = performance.now()
  const candidates = normalizeLabelSpecs(labels)
  if (candidates.length === 0) {
    return yield* new PsionicServiceError({
      code: "invalid_request",
      tier: "LocalOnDevice",
      message: "classify requires at least 1 candidate label."
    })
  }

  const psionic = yield* PsionicService
  let workingText = text
  let scrubbedRedactions = 0
  if (options.scrubSecretsFirst) {
    const red = yield* psionic.redact(text)
    workingText = red.scrubbedText
    scrubbedRedactions = red.redactionCount
  }

  const providerOpt = yield* Effect.serviceOption(PsionicAiProvider)
  if (Option.isSome(providerOpt) && providerOpt.value.classifyText) {
    const maybeScripted = yield* providerOpt.value.classifyText({
      text: workingText,
      candidates,
      tier: options.preferTier
    })
    if (maybeScripted !== undefined) {
      return {
        label: maybeScripted.selectedId as L,
        confidence: maybeScripted.confidence,
        scores: maybeScripted.scores.map((s) => ({ id: s.id as L, score: s.score })),
        tier: maybeScripted.tier,
        elapsedMs: maybeScripted.elapsedMs,
        scrubbedRedactions
      }
    }
  }

  const hw = yield* psionic.hardwareSnapshot
  const localAdmitted =
    hw.gpuSubmissionGateOpen &&
    admitMobileModelLoad({
      availableJetsamBytes: hw.availableJetsamBytes,
      workingSetBytes: hw.workingSetBytes,
      baseDirtyBytes: 32 * MHP_MIB,
      kvBytesPerToken: 4_096,
      requestedCtxTokens: 512,
      thermalState: hw.thermalState
    }).verdict === "admitted"

  if (
    (options.preferTier === undefined || options.preferTier === "LocalOnDevice") &&
    localAdmitted
  ) {
    const localOut = yield* psionic.selectRoute({
      query: workingText,
      candidates
    })
    return {
      label: localOut.selectedId as L,
      confidence: localOut.confidence,
      scores: localOut.scores.map((s) => ({ id: s.id as L, score: s.score })),
      tier: "LocalOnDevice",
      elapsedMs: localOut.elapsedMs,
      scrubbedRedactions
    }
  }

  // Escalate to PairedHost or OpenAgentsCloud via PsionicService.complete
  const labelNames = candidates.map((c) => c.id)
  const prompt = `Classify the following text into exact one of [${labelNames.join(", ")}]. Respond with the exact label only.\n\nText:\n${workingText}`
  const escalated = yield* psionic.complete({
    prompt,
    model: options.model,
    preferTier:
      options.preferTier === "LocalOnDevice" ? undefined : options.preferTier,
    scrubOutboundSecrets: !options.scrubSecretsFirst
  })
  const cleaned = escalated.text.trim().toLowerCase()
  const matched =
    candidates.find((c) => c.id.toLowerCase() === cleaned) ??
    candidates.find((c) => cleaned.includes(c.id.toLowerCase())) ??
    candidates[0]!

  const uniformRemainder =
    candidates.length > 1 ? 0.1 / (candidates.length - 1) : 0
  const scores = candidates.map((c) => ({
    id: c.typedId,
    score: c.id === matched.id ? (candidates.length > 1 ? 0.9 : 1) : uniformRemainder
  }))

  return {
    label: matched.typedId,
    confidence: candidates.length > 1 ? 0.9 : 1,
    scores,
    tier: escalated.tier,
    elapsedMs: Math.max(0.05, performance.now() - t0),
    scrubbedRedactions: scrubbedRedactions + escalated.scrubbedRedactions
  }
})
