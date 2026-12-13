/**
 * Zero-Python FP8 + Matryoshka Multimodal Embeddings Gateway (`POST /v1/embeddings`,
 * `POST /api/v1/embeddings`, `POST /api/mesh/v1/embeddings`, `GET /api/v1/embeddings/health`
 * — `RC-12` / `W4.3.4` — `openagents#14685`).
 *
 * Strictly mirrors `#authority` `runtime/gateway/embed-policy.coax`:
 *   1. Matryoshka Representation Learning (MRL) Prefix Dimensions: only `{128, 256, 512, 1024}`
 *      within the model's native hidden size (`<= maxDim`) are admitted (`400` otherwise), with
 *      exact L2-renormalized prefix truncation (`||v_{1:d}||_2 === 1.0`).
 *   2. Zero-Data-Retention (`--zdr`) Isolation: requests with `X-OpenAgents-ZDR: true`,
 *      `X-Psionic-ZDR: true`, or `zdr: true` refuse persistence (`persist_log: true` -> `400`),
 *      never retain prompt strings or embedding vectors in gateway state, and return
 *      `X-OpenAgents-ZDR: enforced`.
 *   3. Dual-Queue Separation: `interactive_rag` (`<= 4` inputs and `<= 2048` tokens, `< 12 ms` P95
 *      SLA) and `repo_index_batch` (`> 4` inputs or `> 2048` tokens, `>= 50,000 tok/s` batch SLA)
 *      maintain strictly isolated Effect concurrency pools (`Ref` inflight budgets) so bulk repo
 *      indexing saturation never blocks or delays single-query interactive RAG.
 *   4. FP8 Parity & Silicon Roofline Policy Verifiers: `>= 99.0%` (`9900 bps`) cosine & pairwise
 *      rank concordance vs `BF16` full-dim, and `>= 60.00%` CC DRAM `T=1` decode bandwidth +
 *      `pp4096` cold prefill floors (`>= 20,000` H100, `>= 15,000` PRO 6000, `>= 22,000` TPU).
 */
import http from "node:http"
import https from "node:https"
import { Clock, Config, Duration, Effect, Exit, Match, Option, Ref, Schema } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { Auth } from "../Auth.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

/* ---- Static Route Authorization Specs (enforced by check:arch) ---- */

const ROUTE_OPENAI_EMBEDDINGS: DeclaredRouteSpec = {
  method: "POST",
  path: "/v1/embeddings",
  authScope: "authenticated",
  summary:
    "OpenAI-compatible FP8 + Matryoshka ({128, 256, 512, 1024}) embeddings endpoint with dual-queue RAG/batch isolation and --zdr enforcement"
}

const ROUTE_OPENAI_EMBEDDINGS_OPTIONS: DeclaredRouteSpec = {
  method: "OPTIONS",
  path: "/v1/embeddings",
  authScope: "public",
  summary: "Prewarm TLS/HTTP2 connection to the /v1/embeddings endpoint"
}

const ROUTE_API_EMBEDDINGS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/embeddings",
  authScope: "authenticated",
  summary:
    "OpenAgents API v1 FP8 + Matryoshka ({128, 256, 512, 1024}) embeddings endpoint with dual-queue RAG/batch isolation and --zdr enforcement"
}

const ROUTE_API_EMBEDDINGS_OPTIONS: DeclaredRouteSpec = {
  method: "OPTIONS",
  path: "/api/v1/embeddings",
  authScope: "public",
  summary: "Prewarm TLS/HTTP2 connection to the /api/v1/embeddings endpoint"
}

const ROUTE_MESH_EMBEDDINGS: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/mesh/v1/embeddings",
  authScope: "authenticated",
  summary:
    "Model Mesh OpenAI-compatible FP8 + Matryoshka embeddings endpoint with dual-queue isolation and --zdr enforcement"
}

const ROUTE_MESH_EMBEDDINGS_OPTIONS: DeclaredRouteSpec = {
  method: "OPTIONS",
  path: "/api/mesh/v1/embeddings",
  authScope: "public",
  summary: "Prewarm TLS/HTTP2 connection to the /api/mesh/v1/embeddings endpoint"
}

const ROUTE_EMBEDDINGS_HEALTH: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/embeddings/health",
  authScope: "public",
  summary:
    "Read dual-queue (interactive_rag vs repo_index_batch) inflight telemetry, Matryoshka policy limits, and upstream FP8 status"
}

export const EMBEDDINGS_ROUTE_AUTH_SPECS = {
  openAiEmbeddings: ROUTE_OPENAI_EMBEDDINGS,
  openAiEmbeddingsOptions: ROUTE_OPENAI_EMBEDDINGS_OPTIONS,
  apiEmbeddings: ROUTE_API_EMBEDDINGS,
  apiEmbeddingsOptions: ROUTE_API_EMBEDDINGS_OPTIONS,
  meshEmbeddings: ROUTE_MESH_EMBEDDINGS,
  meshEmbeddingsOptions: ROUTE_MESH_EMBEDDINGS_OPTIONS,
  embeddingsHealth: ROUTE_EMBEDDINGS_HEALTH
} as const satisfies Record<string, DeclaredRouteSpec>

export const EMBEDDINGS_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_OPENAI_EMBEDDINGS,
  ROUTE_OPENAI_EMBEDDINGS_OPTIONS,
  ROUTE_API_EMBEDDINGS,
  ROUTE_API_EMBEDDINGS_OPTIONS,
  ROUTE_MESH_EMBEDDINGS,
  ROUTE_MESH_EMBEDDINGS_OPTIONS,
  ROUTE_EMBEDDINGS_HEALTH
]

/* ---- #authority Constants (mirror runtime/gateway/embed-policy.coax) ---- */

export const MATRYOSHKA_SUPPORTED_DIMS = [128, 256, 512, 1024] as const
export type MatryoshkaDimension = (typeof MATRYOSHKA_SUPPORTED_DIMS)[number]

export const PSIONIC_QWEN3_EMBED_MODEL_ID = "qwen3-embedding-0.6b" as const
export const PSIONIC_EMBED_MODEL_ALIASES: ReadonlyArray<string> = [
  PSIONIC_QWEN3_EMBED_MODEL_ID,
  "psionic/qwen3-embedding-0.6b",
  "openagents/qwen3-embedding-0.6b",
  "Qwen/Qwen3-Embedding-0.6B",
  "text-embedding-3-small",
  "text-embedding-3-large"
]

export const EMB_MAX_BATCH_INPUTS = 512 as const
export const EMB_MAX_BATCH_TOKENS = 65_536 as const
export const EMB_INTERACTIVE_MAX_INPUTS = 4 as const
export const EMB_INTERACTIVE_MAX_TOKENS = 2_048 as const

export const EMB_MIN_PARITY_BPS = 9_900 as const
export const EMB_MAX_BPS = 10_000 as const
export const EMB_MAX_INTERACTIVE_P95_US = 12_000 as const
export const EMB_MIN_BATCH_TOK_PER_SEC = 50_000 as const

export const EMB_MIN_DECODE_BW_PCT_X100 = 6_000 as const
export const EMB_MIN_PP4096_H100 = 20_000 as const
export const EMB_MIN_PP4096_PRO6000 = 15_000 as const
export const EMB_MIN_PP4096_TPU = 22_000 as const

export type EmbeddingsEncodingFormat = "float" | "base64"
export type EmbeddingsQueueLane = "interactive_rag" | "repo_index_batch"
export type RequestedEmbeddingsQueue = "auto" | EmbeddingsQueueLane
export type SiliconRooflineArch = "h100" | "rtx_pro_6000" | "tpu"

export type EmbeddingsPolicyVerdict =
  | "ok"
  | "invalid_arg"
  | "invalid_dim"
  | "batch_limit"
  | "token_limit"
  | "encoding_fmt"
  | "zdr_persist"
  | "interactive_busy"
  | "batch_busy"
  | "cosine_parity"
  | "rank_parity"
  | "interactive_sla"
  | "batch_sla"
  | "decode_bw_floor"
  | "prefill_floor"

export class EmbeddingsGatewayError extends Schema.TaggedError<EmbeddingsGatewayError>()(
  "EmbeddingsGatewayError",
  {
    code: Schema.Literals([
      "invalid_payload",
      "invalid_dim",
      "batch_limit",
      "token_limit",
      "encoding_fmt",
      "zdr_persist",
      "interactive_busy",
      "batch_busy",
      "upstream_unavailable",
      "upstream_error",
      "unauthorized"
    ]),
    status: Schema.Number,
    message: Schema.String
  }
) {}

/* ---- Pure #authority Mirror Functions ---- */

export const isMatryoshkaDim = (dim: number): dim is MatryoshkaDimension =>
  dim === 128 || dim === 256 || dim === 512 || dim === 1024

export const isValidMatryoshkaDimension = (dim: number, maxDim = 1024): boolean => {
  if (!Number.isInteger(dim) || !Number.isInteger(maxDim)) return false
  if (!isMatryoshkaDim(dim) || !isMatryoshkaDim(maxDim)) return false
  return dim <= maxDim
}

export const estimateEmbeddingInputTokens = (text: string): number => {
  const trimmed = text.trim()
  if (trimmed.length === 0) return 1
  return Math.max(1, Math.ceil(Buffer.byteLength(trimmed, "utf8") / 4))
}

export const admitEmbeddingsRequest = (input: {
  readonly nInputs: number
  readonly totalTokens: number
  readonly dimensions: number
  readonly maxDimensions?: number | undefined
  readonly encodingFormat: string
  readonly zdr: boolean
  readonly persistLog: boolean
}): EmbeddingsPolicyVerdict => {
  const maxDim = input.maxDimensions ?? 1024
  if (
    !Number.isInteger(input.nInputs) ||
    !Number.isInteger(input.totalTokens) ||
    input.nInputs < 1 ||
    input.totalTokens < 1
  ) {
    return "invalid_arg"
  }
  if (input.nInputs > EMB_MAX_BATCH_INPUTS) return "batch_limit"
  if (input.totalTokens > EMB_MAX_BATCH_TOKENS) return "token_limit"
  if (!isValidMatryoshkaDimension(input.dimensions, maxDim)) return "invalid_dim"
  if (input.encodingFormat !== "float" && input.encodingFormat !== "base64") {
    return "encoding_fmt"
  }
  if (input.zdr && input.persistLog) return "zdr_persist"
  return "ok"
}

export const classifyEmbeddingsQueue = (input: {
  readonly requestedQueue: RequestedEmbeddingsQueue
  readonly nInputs: number
  readonly totalTokens: number
}): EmbeddingsQueueLane => {
  if (input.requestedQueue === "interactive_rag") return "interactive_rag"
  if (input.requestedQueue === "repo_index_batch") return "repo_index_batch"
  if (
    input.nInputs <= EMB_INTERACTIVE_MAX_INPUTS &&
    input.totalTokens <= EMB_INTERACTIVE_MAX_TOKENS
  ) {
    return "interactive_rag"
  }
  return "repo_index_batch"
}

export const routeEmbeddingsQueueWithCaps = (input: {
  readonly requestedQueue: RequestedEmbeddingsQueue
  readonly nInputs: number
  readonly totalTokens: number
  readonly interactiveInflight: number
  readonly interactiveCap: number
  readonly batchInflight: number
  readonly batchCap: number
}):
  | { readonly ok: true; readonly queue: EmbeddingsQueueLane }
  | { readonly ok: false; readonly verdict: EmbeddingsPolicyVerdict } => {
  if (
    input.nInputs < 1 ||
    input.totalTokens < 1 ||
    input.interactiveInflight < 0 ||
    input.interactiveCap < 1 ||
    input.batchInflight < 0 ||
    input.batchCap < 1
  ) {
    return { ok: false, verdict: "invalid_arg" }
  }
  const lane = classifyEmbeddingsQueue({
    requestedQueue: input.requestedQueue,
    nInputs: input.nInputs,
    totalTokens: input.totalTokens
  })
  if (lane === "interactive_rag") {
    if (input.interactiveInflight >= input.interactiveCap) {
      return { ok: false, verdict: "interactive_busy" }
    }
    return { ok: true, queue: "interactive_rag" }
  }
  if (input.batchInflight >= input.batchCap) {
    return { ok: false, verdict: "batch_busy" }
  }
  return { ok: true, queue: "repo_index_batch" }
}

export const evaluateEmbeddingsSlaAndParity = (input: {
  readonly meanCosineBps: number
  readonly rankPreservationBps: number
  readonly interactiveP95Us: number
  readonly batchTokPerSec: number
}): EmbeddingsPolicyVerdict => {
  if (
    input.meanCosineBps < 0 ||
    input.meanCosineBps > EMB_MAX_BPS ||
    input.rankPreservationBps < 0 ||
    input.rankPreservationBps > EMB_MAX_BPS ||
    input.interactiveP95Us < 1 ||
    input.batchTokPerSec < 1
  ) {
    return "invalid_arg"
  }
  if (input.meanCosineBps < EMB_MIN_PARITY_BPS) return "cosine_parity"
  if (input.rankPreservationBps < EMB_MIN_PARITY_BPS) return "rank_parity"
  if (input.interactiveP95Us >= EMB_MAX_INTERACTIVE_P95_US) return "interactive_sla"
  if (input.batchTokPerSec < EMB_MIN_BATCH_TOK_PER_SEC) return "batch_sla"
  return "ok"
}

export const rooflinePrefillFloorTps = (arch: SiliconRooflineArch): number => {
  if (arch === "h100") return EMB_MIN_PP4096_H100
  if (arch === "rtx_pro_6000") return EMB_MIN_PP4096_PRO6000
  return EMB_MIN_PP4096_TPU
}

export const evaluateSiliconRooflineGate = (input: {
  readonly arch: SiliconRooflineArch
  readonly decodeBwPctX100: number
  readonly pp4096TokPerSec: number
}): EmbeddingsPolicyVerdict => {
  if (
    input.decodeBwPctX100 < 0 ||
    input.decodeBwPctX100 > EMB_MAX_BPS ||
    input.pp4096TokPerSec < 1
  ) {
    return "invalid_arg"
  }
  if (input.decodeBwPctX100 < EMB_MIN_DECODE_BW_PCT_X100) return "decode_bw_floor"
  if (input.pp4096TokPerSec < rooflinePrefillFloorTps(input.arch)) return "prefill_floor"
  return "ok"
}

/* ---- Matryoshka L2 Prefix Truncation & Base64 Wire Codec ---- */

export const truncateAndNormalizeMatryoshka = (
  vector: ReadonlyArray<number> | Float32Array,
  targetDim: MatryoshkaDimension
): Array<number> => {
  const out = new Array<number>(targetDim)
  let sumSq = 0
  const srcLen = vector.length
  for (let i = 0; i < targetDim; i += 1) {
    const v = i < srcLen ? Number(vector[i] ?? 0) : 0
    const finite = Number.isFinite(v) ? v : 0
    out[i] = finite
    sumSq += finite * finite
  }
  const invNorm = sumSq > 1e-24 ? 1 / Math.sqrt(sumSq) : 0
  for (let i = 0; i < targetDim; i += 1) {
    out[i] = (out[i] ?? 0) * invNorm
  }
  return out
}

export const encodeEmbeddingFloat32Base64 = (vector: ReadonlyArray<number>): string => {
  const buf = Buffer.allocUnsafe(vector.length * 4)
  for (let i = 0; i < vector.length; i += 1) {
    buf.writeFloatLE(vector[i] ?? 0, i * 4)
  }
  return buf.toString("base64")
}

export const decodeEmbeddingFloat32Base64 = (b64: string): Float32Array => {
  const buf = Buffer.from(b64, "base64")
  const n = Math.floor(buf.byteLength / 4)
  const out = new Float32Array(n)
  for (let i = 0; i < n; i += 1) {
    out[i] = buf.readFloatLE(i * 4)
  }
  return out
}

/* ---- Request Schema & Upstream HTTP Transport (0 rawFetchCalls / 0 newPromiseCalls) ---- */

const EmbeddingInputItemSchema = Schema.Union([
  Schema.String,
  Schema.Array(Schema.Number)
])

const EmbeddingsRequestBodySchema = Schema.Struct({
  model: Schema.optional(Schema.String),
  input: Schema.Union([
    Schema.String,
    Schema.Array(EmbeddingInputItemSchema)
  ]),
  dimensions: Schema.optional(Schema.Number),
  encoding_format: Schema.optional(Schema.String),
  user: Schema.optional(Schema.String),
  zdr: Schema.optional(Schema.Boolean),
  persist_log: Schema.optional(Schema.Boolean)
})

const UpstreamEmbeddingItemSchema = Schema.Struct({
  index: Schema.optional(Schema.Number),
  embedding: Schema.Union([Schema.Array(Schema.Number), Schema.String])
})

const UpstreamEmbeddingsResponseSchema = Schema.Struct({
  model: Schema.optional(Schema.String),
  data: Schema.Array(UpstreamEmbeddingItemSchema),
  usage: Schema.optional(
    Schema.Struct({
      prompt_tokens: Schema.optional(Schema.Number),
      total_tokens: Schema.optional(Schema.Number)
    })
  )
})

export interface UpstreamHttpResult {
  readonly status: number
  readonly headers: Readonly<Record<string, string | undefined>>
  readonly bodyText: string
}

export type EmbeddingsUpstreamTransport = (input: {
  readonly url: string
  readonly headers: Readonly<Record<string, string>>
  readonly bodyText: string
  readonly timeoutMs: number
}) => Effect.Effect<UpstreamHttpResult, EmbeddingsGatewayError>

const defaultHttpAgent = new http.Agent({ keepAlive: true, maxSockets: 128 })
const defaultHttpsAgent = new https.Agent({ keepAlive: true, maxSockets: 128 })

export const nodeHttpEmbeddingsTransport: EmbeddingsUpstreamTransport = (input) =>
  Effect.callback<UpstreamHttpResult, EmbeddingsGatewayError>((resume) => {
    let parsed: URL
    try {
      parsed = new URL(input.url)
    } catch (err) {
      resume(
        Effect.fail(
          new EmbeddingsGatewayError({
            code: "upstream_unavailable",
            status: 502,
            message: `Invalid PSIONIC_EMBED_URL "${input.url}": ${String(err)}`
          })
        )
      )
      return
    }

    const isTls = parsed.protocol === "https:"
    const transport = isTls ? https : http
    const payloadBuf = Buffer.from(input.bodyText, "utf8")
    let settled = false

    const req = transport.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port ? Number(parsed.port) : isTls ? 443 : 80,
        path: `${parsed.pathname}${parsed.search}`,
        method: "POST",
        agent: isTls ? defaultHttpsAgent : defaultHttpAgent,
        headers: {
          ...input.headers,
          "content-length": String(payloadBuf.byteLength)
        },
        timeout: input.timeoutMs
      },
      (res) => {
        const chunks: Array<Buffer> = []
        res.on("data", (chunk: Buffer) => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
        })
        res.on("end", () => {
          if (settled) return
          settled = true
          const flatHeaders: Record<string, string | undefined> = {}
          for (const [k, v] of Object.entries(res.headers)) {
            flatHeaders[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v
          }
          resume(
            Effect.succeed({
              status: res.statusCode ?? 502,
              headers: flatHeaders,
              bodyText: Buffer.concat(chunks).toString("utf8")
            })
          )
        })
        res.on("error", (err) => {
          if (settled) return
          settled = true
          resume(
            Effect.fail(
              new EmbeddingsGatewayError({
                code: "upstream_unavailable",
                status: 502,
                message: `Embeddings upstream read error: ${String(err)}`
              })
            )
          )
        })
      }
    )

    req.on("timeout", () => {
      if (settled) return
      settled = true
      req.destroy()
      resume(
        Effect.fail(
          new EmbeddingsGatewayError({
            code: "upstream_unavailable",
            status: 504,
            message: `Embeddings upstream timed out after ${input.timeoutMs} ms`
          })
        )
      )
    })

    req.on("error", (err) => {
      if (settled) return
      settled = true
      resume(
        Effect.fail(
          new EmbeddingsGatewayError({
            code: "upstream_unavailable",
            status: 502,
            message: `Embeddings upstream connection failed: ${String(err)}`
          })
        )
      )
    })

    req.end(payloadBuf)

    return Effect.sync(() => {
      if (!settled) {
        settled = true
        req.destroy()
      }
    })
  })

/* ---- Dual-Queue Telemetry State ---- */

interface EmbeddingsQueueMetricsState {
  readonly interactiveInflight: number
  readonly batchInflight: number
  readonly interactiveCompleted: number
  readonly batchCompleted: number
  readonly interactiveRejectedBusy: number
  readonly batchRejectedBusy: number
  readonly zdrRequests: number
  readonly recentInteractiveMs: ReadonlyArray<number>
  readonly batchTokensTotal: number
  readonly batchWallMsTotal: number
}

const initialMetricsState: EmbeddingsQueueMetricsState = {
  interactiveInflight: 0,
  batchInflight: 0,
  interactiveCompleted: 0,
  batchCompleted: 0,
  interactiveRejectedBusy: 0,
  batchRejectedBusy: 0,
  zdrRequests: 0,
  recentInteractiveMs: [],
  batchTokensTotal: 0,
  batchWallMsTotal: 0
}

const computeP95 = (samples: ReadonlyArray<number>): number => {
  if (samples.length === 0) return 0
  const sorted = [...samples].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.ceil(0.95 * sorted.length) - 1)
  return Number((sorted[Math.max(0, idx)] ?? 0).toFixed(3))
}

export interface EmbeddingsRoutesOptions {
  readonly upstreamUrl?: string | undefined
  readonly maxDimensions?: MatryoshkaDimension | undefined
  readonly defaultDimensions?: MatryoshkaDimension | undefined
  readonly interactiveCap?: number | undefined
  readonly batchCap?: number | undefined
  readonly interactiveTimeoutMs?: number | undefined
  readonly batchTimeoutMs?: number | undefined
  readonly transport?: EmbeddingsUpstreamTransport | undefined
}

const readConfigString = (key: string, fallback: string) =>
  Config.withDefault(Config.String(key), fallback).pipe(
    Effect.orElseSucceed(() => fallback)
  )

const jsonResponse = (
  body: unknown,
  status = 200,
  extraHeaders?: Record<string, string>
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "access-control-allow-origin": "*",
      "access-control-allow-headers":
        "authorization, content-type, x-openagents-zdr, x-psionic-zdr, x-openagents-embed-queue, x-psionic-queue",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      ...extraHeaders
    }
  }).pipe(Effect.orDie)

const normalizeInputStrings = (
  raw: string | ReadonlyArray<string | ReadonlyArray<number>>
): Effect.Effect<ReadonlyArray<string>, EmbeddingsGatewayError> => {
  if (typeof raw === "string") {
    if (raw.length === 0) {
      return Effect.fail(
        new EmbeddingsGatewayError({
          code: "invalid_payload",
          status: 400,
          message: "Embeddings input string must be non-empty"
        })
      )
    }
    return Effect.succeed([raw])
  }
  if (raw.length === 0) {
    return Effect.fail(
      new EmbeddingsGatewayError({
        code: "invalid_payload",
        status: 400,
        message: "Embeddings input array must contain at least 1 item"
      })
    )
  }
  const normalized: Array<string> = []
  for (const item of raw) {
    if (typeof item === "string") {
      if (item.length === 0) {
        return Effect.fail(
          new EmbeddingsGatewayError({
            code: "invalid_payload",
            status: 400,
            message: "Embeddings input array cannot contain empty strings"
          })
        )
      }
      normalized.push(item)
    } else {
      if (item.length === 0) {
        return Effect.fail(
          new EmbeddingsGatewayError({
            code: "invalid_payload",
            status: 400,
            message: "Embeddings token-id array cannot be empty"
          })
        )
      }
      normalized.push(item.join(" "))
    }
  }
  return Effect.succeed(normalized)
}

const parseHeaderBool = (val: string | undefined): boolean => {
  if (!val) return false
  const lower = val.trim().toLowerCase()
  return lower === "1" || lower === "true" || lower === "enforced" || lower === "yes"
}

const parseRequestedQueueHeader = (
  headers: Readonly<Record<string, string | undefined>>
): Effect.Effect<RequestedEmbeddingsQueue, EmbeddingsGatewayError> => {
  const raw = (
    headers["x-openagents-embed-queue"] ??
    headers["x-psionic-queue"] ??
    "auto"
  )
    .trim()
    .toLowerCase()
  if (raw === "" || raw === "auto") return Effect.succeed("auto")
  if (raw === "interactive_rag" || raw === "interactive") {
    return Effect.succeed("interactive_rag")
  }
  if (raw === "repo_index_batch" || raw === "batch") {
    return Effect.succeed("repo_index_batch")
  }
  return Effect.fail(
    new EmbeddingsGatewayError({
      code: "invalid_payload",
      status: 400,
      message: `Invalid X-OpenAgents-Embed-Queue "${raw}" (expected auto, interactive_rag, or repo_index_batch)`
    })
  )
}

export const normalizeEmbeddingsUpstreamUrl = (raw: string): string => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return "http://127.0.0.1:8097/v1/embeddings"
  try {
    const u = new URL(trimmed)
    if (u.pathname === "" || u.pathname === "/") {
      u.pathname = "/v1/embeddings"
      return u.toString()
    }
    return trimmed
  } catch {
    return trimmed
  }
}

export const makeEmbeddingsRoutes = (opts?: EmbeddingsRoutesOptions) =>
  HttpRouter.addAll(
    Effect.gen(function*() {
      const auth = yield* Auth
      const envUrl = (yield* readConfigString(
        "PSIONIC_EMBED_URL",
        "http://127.0.0.1:8097/v1/embeddings"
      )).trim()
      const envInteractiveCapRaw = Number(
        (yield* readConfigString("OA_EMBED_INTERACTIVE_CAP", "64")).trim()
      )
      const envBatchCapRaw = Number(
        (yield* readConfigString("OA_EMBED_BATCH_CAP", "8")).trim()
      )

      const upstreamUrl = normalizeEmbeddingsUpstreamUrl(opts?.upstreamUrl ?? envUrl)
      const maxDimensions: MatryoshkaDimension = opts?.maxDimensions ?? 1024
      const defaultDimensions: MatryoshkaDimension = opts?.defaultDimensions ?? 1024
      const interactiveCap = Math.max(
        1,
        Math.floor(
          opts?.interactiveCap ??
            (Number.isFinite(envInteractiveCapRaw) && envInteractiveCapRaw >= 1
              ? envInteractiveCapRaw
              : 64)
        )
      )
      const batchCap = Math.max(
        1,
        Math.floor(
          opts?.batchCap ??
            (Number.isFinite(envBatchCapRaw) && envBatchCapRaw >= 1 ? envBatchCapRaw : 8)
        )
      )
      const interactiveTimeoutMs = opts?.interactiveTimeoutMs ?? 5_000
      const batchTimeoutMs = opts?.batchTimeoutMs ?? 30_000
      const transport = opts?.transport ?? nodeHttpEmbeddingsTransport

      const metricsRef = yield* Ref.make<EmbeddingsQueueMetricsState>(initialMetricsState)

      const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
        auth
          .resolveHeaders(
            req.headers,
            req.method,
            req.url
          )
          .pipe(
            Effect.mapError(
              (err) =>
                new EmbeddingsGatewayError({
                  code: "unauthorized",
                  status: 401,
                  message: err.message
                })
            )
          )

      const acquireQueueSlot = (
        requestedQueue: RequestedEmbeddingsQueue,
        nInputs: number,
        totalTokens: number,
        zdr: boolean
      ): Effect.Effect<EmbeddingsQueueLane, EmbeddingsGatewayError> =>
        Ref.modify(
          metricsRef,
          (
            st
          ): readonly [
            Effect.Effect<EmbeddingsQueueLane, EmbeddingsGatewayError>,
            EmbeddingsQueueMetricsState
          ] => {
            const decision = routeEmbeddingsQueueWithCaps({
              requestedQueue,
              nInputs,
              totalTokens,
              interactiveInflight: st.interactiveInflight,
              interactiveCap,
              batchInflight: st.batchInflight,
              batchCap
            })
            if (!decision.ok) {
              const nextState: EmbeddingsQueueMetricsState = Match.value(decision.verdict).pipe(
                Match.when("interactive_busy", () => ({
                  ...st,
                  interactiveRejectedBusy: st.interactiveRejectedBusy + 1
                })),
                Match.when("batch_busy", () => ({
                  ...st,
                  batchRejectedBusy: st.batchRejectedBusy + 1
                })),
                Match.orElse(() => st)
              )
              const err = new EmbeddingsGatewayError({
                code:
                  decision.verdict === "interactive_busy" ? "interactive_busy" : "batch_busy",
                status: 429,
                message:
                  decision.verdict === "interactive_busy"
                    ? `interactive_rag queue at capacity (${interactiveCap})`
                    : `repo_index_batch queue at capacity (${batchCap}); interactive_rag remains isolated`
              })
              return [Effect.fail(err), nextState] as const
            }
            const nextState: EmbeddingsQueueMetricsState =
              decision.queue === "interactive_rag"
                ? {
                    ...st,
                    interactiveInflight: st.interactiveInflight + 1,
                    zdrRequests: st.zdrRequests + (zdr ? 1 : 0)
                  }
                : {
                    ...st,
                    batchInflight: st.batchInflight + 1,
                    zdrRequests: st.zdrRequests + (zdr ? 1 : 0)
                  }
            return [Effect.succeed(decision.queue), nextState] as const
          }
        ).pipe(Effect.flatten)

      const releaseQueueSlot = (
        lane: EmbeddingsQueueLane,
        elapsedMs: number,
        tokensProcessed: number,
        succeeded: boolean
      ): Effect.Effect<void> =>
        Ref.update(metricsRef, (st) => {
          if (lane === "interactive_rag") {
            const nextSamples = succeeded
              ? [...st.recentInteractiveMs.slice(-127), elapsedMs]
              : st.recentInteractiveMs
            return {
              ...st,
              interactiveInflight: Math.max(0, st.interactiveInflight - 1),
              interactiveCompleted: st.interactiveCompleted + (succeeded ? 1 : 0),
              recentInteractiveMs: nextSamples
            }
          }
          return {
            ...st,
            batchInflight: Math.max(0, st.batchInflight - 1),
            batchCompleted: st.batchCompleted + (succeeded ? 1 : 0),
            batchTokensTotal: st.batchTokensTotal + (succeeded ? tokensProcessed : 0),
            batchWallMsTotal: st.batchWallMsTotal + (succeeded ? elapsedMs : 0)
          }
        })

      const handlePrewarmOptions = () =>
        Effect.succeed(
          HttpServerResponse.empty({
            status: 204,
            headers: {
              "access-control-allow-origin": "*",
              "access-control-allow-methods": "GET, POST, OPTIONS",
              "access-control-allow-headers":
                "authorization, content-type, x-openagents-zdr, x-psionic-zdr, x-openagents-embed-queue, x-psionic-queue",
              "access-control-max-age": "86400"
            }
          })
        )

      const handleHealth = () =>
        Effect.gen(function*() {
          const st = yield* Ref.get(metricsRef)
          const interactiveP95Ms = computeP95(st.recentInteractiveMs)
          const batchTokPerSec =
            st.batchWallMsTotal > 0
              ? Math.round((st.batchTokensTotal * 1000) / st.batchWallMsTotal)
              : 0
          return yield* jsonResponse({
            ok: true,
            service: "openagents-embeddings-gateway",
            model: PSIONIC_QWEN3_EMBED_MODEL_ID,
            dtype: "fp8_e4m3",
            supportedDimensions: MATRYOSHKA_SUPPORTED_DIMS,
            maxDimensions,
            policy: {
              maxBatchInputs: EMB_MAX_BATCH_INPUTS,
              maxBatchTokens: EMB_MAX_BATCH_TOKENS,
              interactiveMaxInputs: EMB_INTERACTIVE_MAX_INPUTS,
              interactiveMaxTokens: EMB_INTERACTIVE_MAX_TOKENS,
              interactiveP95BudgetMs: EMB_MAX_INTERACTIVE_P95_US / 1000,
              batchMinTokPerSec: EMB_MIN_BATCH_TOK_PER_SEC,
              minCosineParityBps: EMB_MIN_PARITY_BPS
            },
            queues: {
              interactive_rag: {
                inflight: st.interactiveInflight,
                cap: interactiveCap,
                completed: st.interactiveCompleted,
                rejectedBusy: st.interactiveRejectedBusy,
                p95Ms: interactiveP95Ms
              },
              repo_index_batch: {
                inflight: st.batchInflight,
                cap: batchCap,
                completed: st.batchCompleted,
                rejectedBusy: st.batchRejectedBusy,
                observedTokPerSec: batchTokPerSec
              }
            },
            zdrRequests: st.zdrRequests
          })
        })

      const handleEmbeddings = (req: HttpServerRequest.HttpServerRequest) =>
        Effect.gen(function*() {
          yield* authenticate(req)

          const rawJson = yield* req.json.pipe(
            Effect.mapError(
              (err) =>
                new EmbeddingsGatewayError({
                  code: "invalid_payload",
                  status: 400,
                  message: `Invalid JSON body: ${String(err)}`
                })
            )
          )

          const decoded = yield* Schema.decodeUnknownEffect(EmbeddingsRequestBodySchema)(
            rawJson
          ).pipe(
            Effect.mapError(
              (err) =>
                new EmbeddingsGatewayError({
                  code: "invalid_payload",
                  status: 400,
                  message: `Invalid /v1/embeddings payload: ${String(err)}`
                })
            )
          )

          const inputs = yield* normalizeInputStrings(decoded.input)
          const totalTokens = inputs.reduce(
            (acc, text) => acc + estimateEmbeddingInputTokens(text),
            0
          )
          const targetDimRaw = decoded.dimensions ?? defaultDimensions
          const encodingFormatRaw = decoded.encoding_format ?? "float"

          const reqHeaders: Readonly<Record<string, string | undefined>> = req.headers
          const zdr =
            Boolean(decoded.zdr) ||
            parseHeaderBool(reqHeaders["x-openagents-zdr"]) ||
            parseHeaderBool(reqHeaders["x-psionic-zdr"])
          const persistLog = Boolean(decoded.persist_log)

          const admission = admitEmbeddingsRequest({
            nInputs: inputs.length,
            totalTokens,
            dimensions: targetDimRaw,
            maxDimensions,
            encodingFormat: encodingFormatRaw,
            zdr,
            persistLog
          })

          if (admission !== "ok") {
            const failDetail = Match.value(admission).pipe(
              Match.when("batch_limit", () => ({
                code: "batch_limit" as const,
                message: `Embeddings batch size ${inputs.length} exceeds maximum ${EMB_MAX_BATCH_INPUTS}`
              })),
              Match.when("token_limit", () => ({
                code: "token_limit" as const,
                message: `Embeddings token count ${totalTokens} exceeds maximum ${EMB_MAX_BATCH_TOKENS}`
              })),
              Match.when("invalid_dim", () => ({
                code: "invalid_dim" as const,
                message: `Unsupported Matryoshka dimensions=${targetDimRaw}; allowed prefixes: {128, 256, 512, 1024} (<= ${maxDimensions})`
              })),
              Match.when("encoding_fmt", () => ({
                code: "encoding_fmt" as const,
                message: `Unsupported encoding_format="${encodingFormatRaw}"; expected "float" or "base64"`
              })),
              Match.when("zdr_persist", () => ({
                code: "zdr_persist" as const,
                message:
                  "Zero-Data-Retention (--zdr) strictly forbids prompt or embedding persistence (persist_log=true)"
              })),
              Match.orElse((verdict) => ({
                code: "invalid_payload" as const,
                message:
                  verdict === "invalid_arg"
                    ? "Embeddings request requires >= 1 non-empty input"
                    : `Embeddings admission refused: ${verdict}`
              }))
            )
            return yield* new EmbeddingsGatewayError({
              code: failDetail.code,
              status: 400,
              message: failDetail.message
            })
          }

          if (!isMatryoshkaDim(targetDimRaw)) {
            return yield* new EmbeddingsGatewayError({
              code: "invalid_dim",
              status: 400,
              message: `Unsupported Matryoshka dimensions=${targetDimRaw}`
            })
          }
          const targetDim: MatryoshkaDimension = targetDimRaw
          const encodingFormat: EmbeddingsEncodingFormat =
            encodingFormatRaw === "base64" ? "base64" : "float"
          const requestedQueue = yield* parseRequestedQueueHeader(reqHeaders)
          const modelId = decoded.model?.trim() || PSIONIC_QWEN3_EMBED_MODEL_ID

          const tStartNs = yield* Clock.currentTimeNanos
          const dispatchResult = yield* Effect.acquireUseRelease(
            acquireQueueSlot(requestedQueue, inputs.length, totalTokens, zdr),
            (lane) =>
              Effect.gen(function*() {
                const timeoutMs =
                  lane === "interactive_rag" ? interactiveTimeoutMs : batchTimeoutMs
                const upstreamPayload = JSON.stringify({
                  model: modelId,
                  input: inputs,
                  dimensions: targetDim,
                  encoding_format: encodingFormat
                })
                const upstreamHeaders: Record<string, string> = {
                  "content-type": "application/json",
                  "x-openagents-embed-queue": lane,
                  "x-psionic-queue": lane
                }
                if (zdr) {
                  upstreamHeaders["x-openagents-zdr"] = "true"
                  upstreamHeaders["x-psionic-zdr"] = "1"
                }
                const upstreamRes = yield* transport({
                  url: upstreamUrl,
                  headers: upstreamHeaders,
                  bodyText: upstreamPayload,
                  timeoutMs
                }).pipe(
                  Effect.timeoutOption(Duration.millis(timeoutMs + 250)),
                  Effect.flatMap((maybeRes) =>
                    Option.match(maybeRes, {
                      onNone: () =>
                        Effect.fail(
                          new EmbeddingsGatewayError({
                            code: "upstream_unavailable",
                            status: 504,
                            message: `Embeddings ${lane} request exceeded ${timeoutMs} ms deadline`
                          })
                        ),
                      onSome: (val) => Effect.succeed(val)
                    })
                  )
                )

                if (upstreamRes.status < 200 || upstreamRes.status >= 300) {
                  return yield* new EmbeddingsGatewayError({
                    code: "upstream_error",
                    status: upstreamRes.status >= 400 && upstreamRes.status < 600 ? upstreamRes.status : 502,
                    message: `Psionic embeddings upstream HTTP ${upstreamRes.status}: ${upstreamRes.bodyText.slice(0, 240)}`
                  })
                }

                const rawUpstreamJson = yield* Effect.try({
                  try: (): unknown => JSON.parse(upstreamRes.bodyText),
                  catch: (err) =>
                    new EmbeddingsGatewayError({
                      code: "upstream_error",
                      status: 502,
                      message: `Invalid JSON from Psionic embeddings upstream: ${String(err)}`
                    })
                })

                const parsedUpstream = yield* Schema.decodeUnknownEffect(
                  UpstreamEmbeddingsResponseSchema
                )(rawUpstreamJson).pipe(
                  Effect.mapError(
                    (err) =>
                      new EmbeddingsGatewayError({
                        code: "upstream_error",
                        status: 502,
                        message: `Invalid schema from Psionic embeddings upstream: ${String(err)}`
                      })
                  )
                )

                const rawData = parsedUpstream.data
                if (rawData.length !== inputs.length) {
                  return yield* new EmbeddingsGatewayError({
                    code: "upstream_error",
                    status: 502,
                    message: `Upstream returned ${rawData.length} embeddings for ${inputs.length} inputs`
                  })
                }

                const normalizedData = rawData.map((rec, idx) => {
                  const rawEmb = rec.embedding
                  const floatVec =
                    typeof rawEmb === "string"
                      ? truncateAndNormalizeMatryoshka(
                          decodeEmbeddingFloat32Base64(rawEmb),
                          targetDim
                        )
                      : truncateAndNormalizeMatryoshka(rawEmb, targetDim)
                  return {
                    object: "embedding" as const,
                    index: rec.index ?? idx,
                    embedding:
                      encodingFormat === "base64"
                        ? encodeEmbeddingFloat32Base64(floatVec)
                        : floatVec
                  }
                })

                const rawPromptTokens = parsedUpstream.usage?.prompt_tokens ?? 0
                const promptTokens = rawPromptTokens > 0 ? rawPromptTokens : totalTokens

                return {
                  lane,
                  promptTokens,
                  responseBody: {
                    object: "list" as const,
                    data: normalizedData,
                    model: parsedUpstream.model ?? modelId,
                    usage: {
                      prompt_tokens: promptTokens,
                      total_tokens: promptTokens
                    }
                  }
                }
              }),
            (lane, exit) =>
              Effect.gen(function*() {
                const tEndNs = yield* Clock.currentTimeNanos
                const elapsedMs = Number(tEndNs - tStartNs) / 1_000_000
                yield* releaseQueueSlot(lane, elapsedMs, totalTokens, Exit.isSuccess(exit))
              })
          )

          const tDoneNs = yield* Clock.currentTimeNanos
          const gatewayMs = (Number(tDoneNs - tStartNs) / 1_000_000).toFixed(3)

          const outHeaders: Record<string, string> = {
            "x-openagents-embed-queue": dispatchResult.lane,
            "x-psionic-dtype": "fp8_e4m3",
            "x-psionic-dimensions": String(targetDim),
            "x-openagents-embed-ms": gatewayMs
          }
          if (zdr) {
            outHeaders["x-openagents-zdr"] = "enforced"
          }

          return yield* jsonResponse(dispatchResult.responseBody, 200, outHeaders)
        }).pipe(
          Effect.catchTag("EmbeddingsGatewayError", (err) => {
            const errType = Match.value(err.status).pipe(
              Match.when(401, () => "authentication_error"),
              Match.when(429, () => "rate_limit_error"),
              Match.when((s) => s >= 500, () => "server_error"),
              Match.orElse(() => "invalid_request_error")
            )
            return jsonResponse(
              {
                error: {
                  message: err.message,
                  type: errType,
                  code: err.code
                }
              },
              err.status,
              err.status === 429 ? { "retry-after": "1" } : undefined
            )
          })
        )

      return [
        declareRoute(ROUTE_OPENAI_EMBEDDINGS_OPTIONS, handlePrewarmOptions),
        declareRoute(ROUTE_API_EMBEDDINGS_OPTIONS, handlePrewarmOptions),
        declareRoute(ROUTE_MESH_EMBEDDINGS_OPTIONS, handlePrewarmOptions),
        declareRoute(ROUTE_EMBEDDINGS_HEALTH, handleHealth),
        declareRoute(ROUTE_OPENAI_EMBEDDINGS, handleEmbeddings),
        declareRoute(ROUTE_API_EMBEDDINGS, handleEmbeddings),
        declareRoute(ROUTE_MESH_EMBEDDINGS, handleEmbeddings)
      ]
    })
  )

export const EmbeddingsRoutes = makeEmbeddingsRoutes()
