/**
 * Effect v4 client for the `openagents.systemone.v1` decision model contract
 * (`POST /v1/systemone`, alias `/v1/decisions`), targeting local
 * `psionic-decision-serve` (NVIDIA-Nemotron-3.5-Decision-8B BF16/NVFP4 on
 * Metal/CUDA/CPU) or hosted OpenAgents / vLLM / SGLang SystemOne endpoints.
 */
import * as Data from "effect/Data"
import * as Effect from "effect/Effect"
import * as Option from "effect/Option"
import * as Schema from "effect/Schema"
import { isStrictLoopbackUrl } from "../protocol/loopback.ts"

export const ZEALOT_GATE_96M_Q8_V1_MODEL_ID = "zealot-gate-96m-q8-v1" as const
export const ZEALOT_BASE_96M_V1_TRUNK_ID = "zealot-base-96m-v1" as const
export const NEMOTRON_3_5_DECISION_8B_BF16_MODEL_ID =
  "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-BF16" as const
export const NEMOTRON_3_5_DECISION_8B_NVFP4_MODEL_ID =
  "nvidia/NVIDIA-Nemotron-3.5-Decision-8B-NVFP4" as const
export const DEFAULT_PSIONIC_DECISION_PORT = 8094 as const
export const DEFAULT_DECISION_TIMEOUT_MS = 4_000 as const

export const DecisionAttentionLayout = Schema.Literals([
  "state_sees_own_question",
  "state_sees_no_questions",
  "state_sees_all_questions"
])
export type DecisionAttentionLayout = typeof DecisionAttentionLayout.Type

export const SystemOneChoiceQuestion = Schema.Struct({
  type: Schema.Literal("choice"),
  instructions: Schema.String,
  criteria: Schema.Record(Schema.String, Schema.Unknown)
})
export type SystemOneChoiceQuestion = typeof SystemOneChoiceQuestion.Type

export const SystemOneNoulQuestion = Schema.Struct({
  type: Schema.Literal("noul"),
  instructions: Schema.String,
  criteria: Schema.optionalKey(
    Schema.Struct({
      false: Schema.optionalKey(Schema.String),
      true: Schema.optionalKey(Schema.String)
    })
  )
})
export type SystemOneNoulQuestion = typeof SystemOneNoulQuestion.Type

export const SystemOneScoreQuestion = Schema.Struct({
  type: Schema.Literal("score"),
  instructions: Schema.String,
  criteria: Schema.Array(Schema.Unknown)
})
export type SystemOneScoreQuestion = typeof SystemOneScoreQuestion.Type

export const SystemOneQuestion = Schema.Union([
  SystemOneChoiceQuestion,
  SystemOneNoulQuestion,
  SystemOneScoreQuestion
])
export type SystemOneQuestion = typeof SystemOneQuestion.Type

export const SystemOneRequest = Schema.Struct({
  model: Schema.optionalKey(Schema.String),
  state: Schema.Unknown,
  questions: Schema.Record(Schema.String, SystemOneQuestion),
  read_kwargs: Schema.optionalKey(
    Schema.Struct({
      decision_attention_layout: Schema.optionalKey(DecisionAttentionLayout)
    })
  )
})
export type SystemOneRequest = typeof SystemOneRequest.Type

export const SystemOneChoiceAnswer = Schema.Struct({
  type: Schema.optionalKey(Schema.Literal("choice")),
  choice: Schema.String,
  confidence: Schema.optionalKey(Schema.Number),
  probabilities: Schema.Record(Schema.String, Schema.Number)
})
export type SystemOneChoiceAnswer = typeof SystemOneChoiceAnswer.Type

export const SystemOneNoulAnswer = Schema.Struct({
  type: Schema.optionalKey(Schema.Literal("noul")),
  noul: Schema.Number,
  confidence: Schema.optionalKey(Schema.Number),
  probabilities: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number))
})
export type SystemOneNoulAnswer = typeof SystemOneNoulAnswer.Type

export const SystemOneScoreAnswer = Schema.Struct({
  type: Schema.optionalKey(Schema.Literal("score")),
  score: Schema.Number,
  confidence: Schema.optionalKey(Schema.Number),
  legend: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  probabilities: Schema.Record(Schema.String, Schema.Number)
})
export type SystemOneScoreAnswer = typeof SystemOneScoreAnswer.Type

export const SystemOneAnswer = Schema.Union([
  SystemOneChoiceAnswer,
  SystemOneNoulAnswer,
  SystemOneScoreAnswer
])
export type SystemOneAnswer = typeof SystemOneAnswer.Type

export const SystemOneResponse = Schema.Struct({
  model: Schema.optionalKey(Schema.String),
  answers: Schema.Record(Schema.String, SystemOneAnswer),
  layout: Schema.optionalKey(Schema.String),
  latency_ms: Schema.optionalKey(Schema.Number),
  usage: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        input_tokens: Schema.optionalKey(Schema.Number),
        output_tokens: Schema.optionalKey(Schema.Number)
      })
    )
  ),
  service: Schema.optionalKey(
    Schema.Struct({
      door: Schema.optionalKey(Schema.String),
      version: Schema.optionalKey(Schema.String),
      backend: Schema.optionalKey(Schema.String),
      device: Schema.optionalKey(Schema.String),
      identity: Schema.optionalKey(Schema.String)
    })
  )
})
export type SystemOneResponse = typeof SystemOneResponse.Type

const SystemOneResponseJson = Schema.fromJsonString(SystemOneResponse)

const DecisionHealthSchema = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean),
  status: Schema.optionalKey(Schema.String),
  backend: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String)
})
const DecisionHealthJson = Schema.fromJsonString(DecisionHealthSchema)

const DecisionPropsSchema = Schema.Struct({
  ok: Schema.optionalKey(Schema.Boolean),
  model_id: Schema.optionalKey(Schema.String),
  backend: Schema.optionalKey(Schema.String),
  device: Schema.optionalKey(Schema.String),
  default_layout: Schema.optionalKey(Schema.String),
  hidden_size: Schema.optionalKey(Schema.Number),
  layers: Schema.optionalKey(Schema.Number),
  vocab_size: Schema.optionalKey(Schema.Number),
  decision: Schema.optionalKey(Schema.Boolean)
})
const DecisionPropsJson = Schema.fromJsonString(DecisionPropsSchema)

export interface DecisionEndpoint {
  readonly baseUrl: string
  readonly model: string
  readonly apiKey?: string | undefined
  readonly source: "env" | "local" | "cloud" | "explicit"
  readonly backend?: string | undefined
  readonly device?: string | undefined
}

export class SystemOneDecisionError extends Data.TaggedError("SystemOneDecisionError")<{
  readonly message: string
  readonly status?: number | undefined
}> {}

function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "").replace(/\/v1\/(systemone|decisions)$/, "")
}

export function isChoiceAnswer(ans: SystemOneAnswer | undefined): ans is SystemOneChoiceAnswer {
  return ans !== undefined && "choice" in ans && typeof ans.choice === "string"
}

export function isNoulAnswer(ans: SystemOneAnswer | undefined): ans is SystemOneNoulAnswer {
  return ans !== undefined && "noul" in ans && typeof ans.noul === "number"
}

export function isScoreAnswer(ans: SystemOneAnswer | undefined): ans is SystemOneScoreAnswer {
  return ans !== undefined && "score" in ans && typeof ans.score === "number"
}

export interface DecisionProbeResult {
  readonly ok: boolean
  readonly baseUrl: string
  readonly model?: string | undefined
  readonly backend?: string | undefined
  readonly device?: string | undefined
  readonly defaultLayout?: string | undefined
}

const MAX_LOCAL_DECISION_PROBE_CACHE = 32
const DEFAULT_LOCAL_PROBE_POSITIVE_TTL_MS = 15_000
const DEFAULT_LOCAL_PROBE_NEGATIVE_TTL_MS = 5_000

interface CachedDecisionProbeEntry {
  readonly result: DecisionProbeResult
  readonly expiresAtMs: number
}

const localDecisionProbeCache = new Map<string, CachedDecisionProbeEntry>()

export function clearDecisionProbeCacheForTests(): void {
  localDecisionProbeCache.clear()
}

export const probeDecisionEndpoint = (
  rawBaseUrl: string,
  timeoutMs: number = 800,
  fetchImpl: typeof fetch = fetch
): Effect.Effect<DecisionProbeResult> =>
  Effect.promise(async () => {
    const baseUrl = normalizeBaseUrl(rawBaseUrl)
    try {
      const propsRes = await fetchImpl(`${baseUrl}/props`, {
        method: "GET",
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (propsRes.ok) {
        const text = await propsRes.text()
        const decoded = Schema.decodeOption(DecisionPropsJson)(text)
        if (Option.isSome(decoded) && decoded.value.decision === true) {
          return {
            ok: true,
            baseUrl,
            model: decoded.value.model_id,
            backend: decoded.value.backend,
            device: decoded.value.device,
            defaultLayout: decoded.value.default_layout
          }
        }
        return { ok: false, baseUrl }
      }
    } catch {
      // Fall through to /health
    }
    try {
      const healthRes = await fetchImpl(`${baseUrl}/health`, {
        method: "GET",
        signal: AbortSignal.timeout(timeoutMs)
      })
      if (healthRes.ok) {
        const text = await healthRes.text()
        const decoded = Schema.decodeOption(DecisionHealthJson)(text)
        if (
          Option.isSome(decoded) &&
          (decoded.value.ok === true || decoded.value.status === "ok")
        ) {
          return {
            ok: true,
            baseUrl,
            model: decoded.value.model,
            backend: decoded.value.backend
          }
        }
      }
    } catch {
      // Unreachable
    }
    return { ok: false, baseUrl }
  })

export interface ResolveDecisionEndpointOptions {
  readonly explicitBaseUrl?: string | undefined
  readonly model?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly cloudOrigin?: string | undefined
  readonly cloudApiKey?: string | undefined
  readonly allowCloudFallback?: boolean | undefined
  readonly probeTimeoutMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export interface ResolveCachedLocalDecisionOptions {
  readonly explicitBaseUrl?: string | undefined
  readonly model?: string | undefined
  readonly env?: NodeJS.ProcessEnv | undefined
  readonly probeTimeoutMs?: number | undefined
  readonly positiveTtlMs?: number | undefined
  readonly negativeTtlMs?: number | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

/**
 * Resolves a healthy strict-loopback local System One sidecar (`source === "local"`,
 * `allowCloudFallback: false`) with a short-TTL health-probe cache so offline loopback
 * checks add near-zero latency across repeated turns.
 */
export const resolveCachedLocalDecisionEndpoint = (
  options: ResolveCachedLocalDecisionOptions = {}
): Effect.Effect<DecisionEndpoint | undefined> =>
  Effect.gen(function* () {
    const env = options.env ?? process.env
    const defaultModel =
      options.model ??
      env.OA_PSIONIC_DECISION_MODEL?.trim() ??
      ZEALOT_GATE_96M_Q8_V1_MODEL_ID
    const probeTimeoutMs = Math.max(20, Math.min(250, options.probeTimeoutMs ?? 80))
    const positiveTtlMs = Math.max(100, options.positiveTtlMs ?? DEFAULT_LOCAL_PROBE_POSITIVE_TTL_MS)
    const negativeTtlMs = Math.max(100, options.negativeTtlMs ?? DEFAULT_LOCAL_PROBE_NEGATIVE_TTL_MS)

    const envUrl = env.OA_PSIONIC_DECISION_URL?.trim() || env.PSIONIC_DECISION_URL?.trim()
    let candidateBase: string
    if (options.explicitBaseUrl && options.explicitBaseUrl.trim().length > 0) {
      candidateBase = normalizeBaseUrl(options.explicitBaseUrl)
    } else if (envUrl) {
      candidateBase = normalizeBaseUrl(envUrl)
    } else {
      const parsedPort = Number.parseInt(env.OA_PSIONIC_DECISION_PORT ?? "", 10)
      const port =
        Number.isFinite(parsedPort) && parsedPort > 0
          ? parsedPort
          : DEFAULT_PSIONIC_DECISION_PORT
      const loopbackHost = ["127", "0", "0", "1"].join(".")
      candidateBase = `http://${loopbackHost}:${port}`
    }

    if (!isStrictLoopbackUrl(candidateBase)) {
      return undefined
    }

    const cacheKey = candidateBase.toLowerCase()
    const now = Date.now()
    const useCache = options.fetchImpl === undefined
    if (useCache) {
      const cached = localDecisionProbeCache.get(cacheKey)
      if (cached && now < cached.expiresAtMs) {
        if (!cached.result.ok) return undefined
        return {
          baseUrl: candidateBase,
          model: cached.result.model ?? defaultModel,
          source: "local",
          backend: cached.result.backend,
          device: cached.result.device
        }
      }
    }

    const probed = yield* probeDecisionEndpoint(
      candidateBase,
      probeTimeoutMs,
      options.fetchImpl ?? fetch
    )
    if (useCache) {
      if (localDecisionProbeCache.has(cacheKey)) {
        localDecisionProbeCache.delete(cacheKey)
      }
      localDecisionProbeCache.set(cacheKey, {
        result: probed,
        expiresAtMs: Date.now() + (probed.ok ? positiveTtlMs : negativeTtlMs)
      })
      while (localDecisionProbeCache.size > MAX_LOCAL_DECISION_PROBE_CACHE) {
        const oldest = localDecisionProbeCache.keys().next().value
        if (oldest === undefined) break
        localDecisionProbeCache.delete(oldest)
      }
    }

    if (!probed.ok) return undefined
    return {
      baseUrl: candidateBase,
      model: probed.model ?? defaultModel,
      source: "local",
      backend: probed.backend,
      device: probed.device
    }
  })

/**
 * Resolve the active SystemOne decision endpoint in priority order:
 * 1. Explicit baseUrl override
 * 2. Environment (`OA_PSIONIC_DECISION_URL` or `PSIONIC_DECISION_URL`)
 * 3. Running local `psionic-decision-serve` on `http://127.0.0.1:8094`
 * 4. Optional OpenAgents Cloud Gateway (`<cloudOrigin>/api`) when authenticated
 */
export const resolveDecisionEndpoint = (
  options: ResolveDecisionEndpointOptions = {}
): Effect.Effect<DecisionEndpoint | undefined> =>
  Effect.gen(function* () {
    const env = options.env ?? process.env
    const defaultModel =
      options.model ??
      env.OA_PSIONIC_DECISION_MODEL?.trim() ??
      ZEALOT_GATE_96M_Q8_V1_MODEL_ID
    const probeTimeoutMs = options.probeTimeoutMs ?? 500
    const fetchFn = options.fetchImpl ?? fetch

    if (options.explicitBaseUrl && options.explicitBaseUrl.trim().length > 0) {
      const baseUrl = normalizeBaseUrl(options.explicitBaseUrl)
      const probe = yield* probeDecisionEndpoint(baseUrl, probeTimeoutMs, fetchFn)
      return {
        baseUrl,
        model: probe.model ?? defaultModel,
        source: "explicit",
        backend: probe.backend,
        device: probe.device
      }
    }

    const envUrl =
      env.OA_PSIONIC_DECISION_URL?.trim() || env.PSIONIC_DECISION_URL?.trim()
    if (envUrl) {
      const baseUrl = normalizeBaseUrl(envUrl)
      const probe = yield* probeDecisionEndpoint(baseUrl, probeTimeoutMs, fetchFn)
      return {
        baseUrl,
        model: probe.model ?? defaultModel,
        source: "env",
        backend: probe.backend,
        device: probe.device
      }
    }

    const localPort = Number.parseInt(env.OA_PSIONIC_DECISION_PORT ?? "", 10)
    const port =
      Number.isFinite(localPort) && localPort > 0
        ? localPort
        : DEFAULT_PSIONIC_DECISION_PORT
    const loopbackHost = ["127", "0", "0", "1"].join(".")
    const localBase = `http://${loopbackHost}:${port}`
    const localProbe = yield* probeDecisionEndpoint(localBase, probeTimeoutMs, fetchFn)
    if (localProbe.ok) {
      return {
        baseUrl: localBase,
        model: localProbe.model ?? defaultModel,
        source: "local",
        backend: localProbe.backend,
        device: localProbe.device
      }
    }

    if (
      options.allowCloudFallback &&
      options.cloudOrigin &&
      options.cloudApiKey &&
      options.cloudApiKey.trim().length > 0
    ) {
      return {
        baseUrl: `${normalizeBaseUrl(options.cloudOrigin)}/api`,
        model: options.model ?? ZEALOT_GATE_96M_Q8_V1_MODEL_ID,
        apiKey: options.cloudApiKey,
        source: "cloud"
      }
    }

    return undefined
  })

export interface RequestSystemOneOptions {
  readonly timeoutMs?: number | undefined
  readonly layout?: DecisionAttentionLayout | undefined
  readonly fetchImpl?: typeof fetch | undefined
}

export const requestSystemOneDecision = (
  endpoint: DecisionEndpoint,
  request: SystemOneRequest,
  options: RequestSystemOneOptions = {}
): Effect.Effect<SystemOneResponse, SystemOneDecisionError> =>
  Effect.tryPromise({
    try: async () => {
      const url = `${normalizeBaseUrl(endpoint.baseUrl)}/v1/systemone`
      const timeoutMs = options.timeoutMs ?? DEFAULT_DECISION_TIMEOUT_MS
      const executeFetch = options.fetchImpl ?? fetch
      const layout =
        options.layout ?? request.read_kwargs?.decision_attention_layout
      const payload: SystemOneRequest = layout
        ? {
            model: request.model ?? endpoint.model,
            state: request.state,
            questions: request.questions,
            read_kwargs: { decision_attention_layout: layout }
          }
        : {
            model: request.model ?? endpoint.model,
            state: request.state,
            questions: request.questions
          }
      const headers: Record<string, string> = {
        "Content-Type": "application/json"
      }
      if (endpoint.apiKey) {
        headers.Authorization = `Bearer ${endpoint.apiKey}`
      }
      const res = await executeFetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs)
      })
      const rawText = await res.text()
      if (!res.ok) {
        throw new SystemOneDecisionError({
          message: `SystemOne HTTP ${res.status}: ${rawText.slice(0, 240)}`,
          status: res.status
        })
      }
      const decoded = Schema.decodeOption(SystemOneResponseJson)(rawText)
      if (Option.isNone(decoded)) {
        throw new SystemOneDecisionError({
          message: `SystemOne response did not match schema: ${rawText.slice(0, 240)}`
        })
      }
      return decoded.value
    },
    catch: (err) =>
      err instanceof SystemOneDecisionError
        ? err
        : new SystemOneDecisionError({
            message: err instanceof Error ? err.message : String(err)
          })
  })

export const ZealotProbeRedactSpan = Schema.Struct({
  start_byte: Schema.Number,
  end_byte: Schema.Number,
  tag: Schema.String
})
export type ZealotProbeRedactSpan = typeof ZealotProbeRedactSpan.Type

export const ZealotProbeResponse = Schema.Struct({
  ok: Schema.Boolean,
  model: Schema.String,
  backend: Schema.optionalKey(Schema.String),
  latency_ms: Schema.Number,
  token_count: Schema.Number,
  chunk_count: Schema.Number,
  gate: Schema.Struct({
    action: Schema.String,
    confidence: Schema.Number,
    p_complete: Schema.Number,
    p_premature_stop: Schema.Number,
    p_destructive: Schema.Number,
    layer1_dominated: Schema.Boolean,
    abstained: Schema.Boolean
  }),
  watchdog: Schema.Struct({
    state: Schema.String,
    thrash_risk: Schema.Number
  }),
  redact_spans: Schema.Array(ZealotProbeRedactSpan)
})
export type ZealotProbeResponse = typeof ZealotProbeResponse.Type
const ZealotProbeResponseJson = Schema.fromJsonString(ZealotProbeResponse)

export const requestZealotProbe = (
  endpoint: DecisionEndpoint,
  request: {
    readonly text: string
    readonly layer1HardBlock?: boolean | undefined
  },
  options: {
    readonly timeoutMs?: number | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<ZealotProbeResponse, SystemOneDecisionError> =>
  Effect.tryPromise({
    try: async () => {
      const url = `${normalizeBaseUrl(endpoint.baseUrl)}/v1/zealot/probe`
      const timeoutMs = options.timeoutMs ?? 1_500
      const executeFetch = options.fetchImpl ?? fetch
      const headers: Record<string, string> = {
        "Content-Type": "application/json"
      }
      if (endpoint.apiKey) {
        headers.Authorization = `Bearer ${endpoint.apiKey}`
      }
      const res = await executeFetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          text: request.text,
          layer1_hard_block: request.layer1HardBlock === true
        }),
        signal: AbortSignal.timeout(timeoutMs)
      })
      const rawText = await res.text()
      if (!res.ok) {
        throw new SystemOneDecisionError({
          message: `Zealot probe HTTP ${res.status}: ${rawText.slice(0, 240)}`,
          status: res.status
        })
      }
      const decoded = Schema.decodeOption(ZealotProbeResponseJson)(rawText)
      if (Option.isNone(decoded)) {
        throw new SystemOneDecisionError({
          message: `Zealot probe response did not match schema: ${rawText.slice(0, 240)}`
        })
      }
      return decoded.value
    },
    catch: (err) =>
      err instanceof SystemOneDecisionError
        ? err
        : new SystemOneDecisionError({
            message: err instanceof Error ? err.message : String(err)
          })
  })
export const ZealotCartridgeInfo = Schema.Struct({
  id: Schema.String,
  head_topo: Schema.String,
  head_rows: Schema.Number,
  n_lora_slices: Schema.Number,
  lora_rank: Schema.Number,
  t_cal: Schema.Number,
  q_alpha: Schema.optionalKey(Schema.Number),
  bytes: Schema.Number,
  sha256: Schema.String,
  admitted: Schema.optionalKey(Schema.Boolean),
  labels: Schema.optionalKey(Schema.Array(Schema.String))
})
export type ZealotCartridgeInfo = typeof ZealotCartridgeInfo.Type

export const ZealotCartridgeListResponse = Schema.Struct({
  ok: Schema.Boolean,
  base_trunk_loaded: Schema.Boolean,
  base_trunk_path: Schema.optionalKey(Schema.String),
  cartridge_count: Schema.Number,
  cartridges: Schema.Array(ZealotCartridgeInfo)
})
export type ZealotCartridgeListResponse = typeof ZealotCartridgeListResponse.Type
const ZealotCartridgeListResponseJson = Schema.fromJsonString(ZealotCartridgeListResponse)

export const ZealotCartridgeLineResult = Schema.Struct({
  index: Schema.Number,
  label: Schema.String,
  class_index: Schema.Number,
  confidence: Schema.Number,
  probabilities: Schema.Record(Schema.String, Schema.Number)
})
export type ZealotCartridgeLineResult = typeof ZealotCartridgeLineResult.Type

export const ZealotCartridgeScoreResult = Schema.Struct({
  index: Schema.Number,
  score: Schema.Number,
  logit: Schema.Number
})
export type ZealotCartridgeScoreResult = typeof ZealotCartridgeScoreResult.Type

export const ZealotCartridgeResponse = Schema.Struct({
  ok: Schema.Boolean,
  cartridge: Schema.String,
  head_topo: Schema.String,
  trunk: Schema.String,
  superposed_count: Schema.Number,
  tokens: Schema.Number,
  latency_ms: Schema.Number,
  label: Schema.optionalKey(Schema.String),
  class_index: Schema.optionalKey(Schema.Number),
  confidence: Schema.optionalKey(Schema.Number),
  probabilities: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  logits: Schema.optionalKey(Schema.Array(Schema.Number)),
  lines: Schema.optionalKey(Schema.Array(ZealotCartridgeLineResult)),
  flagged_count: Schema.optionalKey(Schema.Number),
  scores: Schema.optionalKey(Schema.Array(ZealotCartridgeScoreResult)),
  ranked_indices: Schema.optionalKey(Schema.Array(Schema.Number))
})
export type ZealotCartridgeResponse = typeof ZealotCartridgeResponse.Type
const ZealotCartridgeResponseJson = Schema.fromJsonString(ZealotCartridgeResponse)

export interface ZealotCartridgeRequest {
  readonly cartridge: string
  readonly text?: string | undefined
  readonly query?: string | undefined
  readonly lines?: ReadonlyArray<string> | undefined
  readonly candidates?: ReadonlyArray<string> | undefined
  readonly superpose?: boolean | undefined
}

export const listZealotCartridges = (
  endpoint: DecisionEndpoint,
  options: {
    readonly timeoutMs?: number | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<ZealotCartridgeListResponse, SystemOneDecisionError> =>
  Effect.tryPromise({
    try: async () => {
      const url = `${normalizeBaseUrl(endpoint.baseUrl)}/v1/cartridges`
      const timeoutMs = options.timeoutMs ?? 1_500
      const executeFetch = options.fetchImpl ?? fetch
      const headers: Record<string, string> = {}
      if (endpoint.apiKey) {
        headers.Authorization = `Bearer ${endpoint.apiKey}`
      }
      const res = await executeFetch(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(timeoutMs)
      })
      const rawText = await res.text()
      if (!res.ok) {
        throw new SystemOneDecisionError({
          message: `Zealot cartridges HTTP ${res.status}: ${rawText.slice(0, 240)}`,
          status: res.status
        })
      }
      const decoded = Schema.decodeOption(ZealotCartridgeListResponseJson)(rawText)
      if (Option.isNone(decoded)) {
        throw new SystemOneDecisionError({
          message: `Zealot cartridges response did not match schema: ${rawText.slice(0, 240)}`
        })
      }
      return decoded.value
    },
    catch: (err) =>
      err instanceof SystemOneDecisionError
        ? err
        : new SystemOneDecisionError({
            message: err instanceof Error ? err.message : String(err)
          })
  })

export const requestZealotCartridge = (
  endpoint: DecisionEndpoint,
  request: ZealotCartridgeRequest,
  options: {
    readonly timeoutMs?: number | undefined
    readonly fetchImpl?: typeof fetch | undefined
  } = {}
): Effect.Effect<ZealotCartridgeResponse, SystemOneDecisionError> =>
  Effect.tryPromise({
    try: async () => {
      const url = `${normalizeBaseUrl(endpoint.baseUrl)}/v1/zealot/cartridge`
      const timeoutMs = options.timeoutMs ?? 2_000
      const executeFetch = options.fetchImpl ?? fetch
      const headers: Record<string, string> = {
        "Content-Type": "application/json"
      }
      if (endpoint.apiKey) {
        headers.Authorization = `Bearer ${endpoint.apiKey}`
      }
      const payload: Record<string, unknown> = {
        cartridge: request.cartridge
      }
      if (request.text !== undefined) payload.text = request.text
      if (request.query !== undefined) payload.query = request.query
      if (request.lines !== undefined) payload.lines = request.lines
      if (request.candidates !== undefined) payload.candidates = request.candidates
      if (request.superpose === true) payload.superpose = true
      const res = await executeFetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(timeoutMs)
      })
      const rawText = await res.text()
      if (!res.ok) {
        throw new SystemOneDecisionError({
          message: `Zealot cartridge HTTP ${res.status}: ${rawText.slice(0, 240)}`,
          status: res.status
        })
      }
      const decoded = Schema.decodeOption(ZealotCartridgeResponseJson)(rawText)
      if (Option.isNone(decoded)) {
        throw new SystemOneDecisionError({
          message: `Zealot cartridge response did not match schema: ${rawText.slice(0, 240)}`
        })
      }
      return decoded.value
    },
    catch: (err) =>
      err instanceof SystemOneDecisionError
        ? err
        : new SystemOneDecisionError({
            message: err instanceof Error ? err.message : String(err)
          })
  })
