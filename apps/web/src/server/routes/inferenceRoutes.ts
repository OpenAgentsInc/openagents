/**
 * OpenAgents Cloud Hosted Inference Gateway (`POST /api/v1/inference`):
 *
 * Accepts OpenAI-compatible Chat Completions requests from authenticated OpenAgents
 * Desktop, CLI, and Cloud clients (`Authorization: Bearer oa_at_...` WorkOS session,
 * signed session cookie, or allowlisted NIP-98 Nostr HTTP auth) and relays streaming
 * SSE or non-streaming JSON responses from Vertex AI (`us` multi-region first, with
 * automatic `global` fallback on 429/5xx/network errors).
 *
 * Provider credentials stay strictly server-side (`OA_VERTEX_SERVICE_ACCOUNT_JSON` or
 * `GOOGLE_APPLICATION_CREDENTIALS`) and are never exposed to clients.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import { Data, Duration, Effect, Fiber, Queue, Stream } from "effect"

class InferenceGatewayError extends Data.TaggedError("InferenceGatewayError")<{
  readonly message: string
}> {}
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { resolveRequestOrigin } from "../../mcp/OAuthServer.ts"
import {
  computeInferenceCostMicros,
  STARTER_CREDIT_DOLLARS
} from "@openagentsinc/shared/credits.ts"
import { resolveEffectiveBillingTarget } from "../resolveEffectiveBillingTarget.ts"
import {
  meshPrivacyTierSatisfies,
  parseMeshPrivacyTier,
  parseModelAndPrivacyTier,
  type MeshPrivacyTier
} from "@openagentsinc/shared/mesh.ts"
import {
  decodeInferenceRequestBodyStream,
  MAX_INFERENCE_DECODED_BYTES,
  type DecodeInferenceBodyResult,
  type SupportedInferenceContentEncoding
} from "@openagentsinc/shared/node/inference-compression.ts"
import {
  isUpstreamMalformedMediaError,
  sanitizeMultimodalMessages
} from "@openagentsinc/shared/vertex-media.ts"
import {
  applyVertexThinkingConfig,
  rewriteVertexThoughtJsonPayload,
  rewriteVertexThoughtSseLine
} from "@openagentsinc/shared/vertex-thoughts.ts"
import { Auth, AuthError, type AuthPrincipal } from "../Auth.ts"
import { CreditLedgerService } from "../CreditLedgerService.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import {
  declareRoute,
  INFERENCE_ROUTE_AUTH_SPECS,
  INFERENCE_ROUTE_SPECS
} from "./routeAuth.ts"

export { INFERENCE_ROUTE_SPECS }

export const CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID = "confidential/psionic-qwen4" as const
export const CONFIDENTIAL_PSIONIC_QWEN4_UPSTREAM_MODEL = "qwen4-35b-a3b" as const

export const isConfidentialPsionicModel = (model: string): boolean => {
  const clean = model.trim().toLowerCase()
  return (
    clean === CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID ||
    clean === "confidential/psionic-qwen4-35b-a3b" ||
    clean === "psionic-qwen4"
  )
}

export const INFERENCE_MODEL_MAP: Readonly<Record<string, string>> = {
  openagents: "google/gemini-4-neon",
  "openagents/cloud": "google/gemini-4-neon",
  "agent-q/agent-q": "google/gemini-4-neon",
  "agent-q": "google/gemini-4-neon",
  "google/gemini-4-neon": "google/gemini-4-neon",
  "gemini-4-neon": "google/gemini-4-neon",
  "google/gemini-4-carbon": "google/gemini-4-carbon",
  "gemini-4-carbon": "google/gemini-4-carbon",
  "google/gemini-4-hydrogen": "google/gemini-4-hydrogen",
  "gemini-4-hydrogen": "google/gemini-4-hydrogen",
  "google/gemini-4-argon": "google/gemini-4-argon",
  "gemini-4-argon": "google/gemini-4-argon",
  "google/gemini-3.8-flash": "google/gemini-3.8-flash",
  "gemini-3.8-flash": "google/gemini-3.8-flash",
  "confidential/psionic-qwen4": CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID,
  "confidential/psionic-qwen4-35b-a3b": CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID,
  "psionic-qwen4": CONFIDENTIAL_PSIONIC_QWEN4_MODEL_ID
}

const VERTEX_TOKEN_TTL_MS = 45 * 60 * 1000
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token"
const CLOUD_PLATFORM_SCOPE = "https://www.googleapis.com/auth/cloud-platform"

interface VertexServiceAccount {
  readonly client_email: string
  readonly private_key: string
  readonly project_id?: string | undefined
  readonly token_uri?: string | undefined
}

interface CachedVertexToken {
  readonly cacheKey: string
  readonly accessToken: string
  readonly expiresAtMs: number
}

let cachedVertexToken: CachedVertexToken | null = null
let inFlightTokenPromise: Promise<string> | null = null

export const resetInferenceTokenCacheForTests = (): void => {
  cachedVertexToken = null
  inFlightTokenPromise = null
}

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: {
      "cache-control": "no-store, private",
      "x-content-type-options": "nosniff"
    }
  }).pipe(Effect.orDie)

const buildExpectedRequestUrl = (req: HttpServerRequest.HttpServerRequest): string => {
  const candidate =
    typeof req.originalUrl === "string" &&
    (req.originalUrl.startsWith("https://") || req.originalUrl.startsWith("http://"))
      ? req.originalUrl
      : req.url
  if (candidate.startsWith("https://") || candidate.startsWith("http://")) {
    return candidate
  }
  const origin = resolveRequestOrigin(req.headers)
  const pathPart = candidate.startsWith("/") ? candidate : `/${candidate}`
  return `${origin}${pathPart}`
}

const parseHexPubkeySet = (raw: string | undefined): ReadonlySet<string> => {
  const out = new Set<string>()
  if (!raw) return out
  for (const part of raw.split(",")) {
    const trimmed = part.trim().toLowerCase()
    if (/^[0-9a-f]{64}$/.test(trimmed)) {
      out.add(trimmed)
    }
  }
  return out
}

export const isPrincipalAuthorizedForInference = (
  principal: AuthPrincipal,
  env: Readonly<Record<string, string | undefined>> = process.env
): boolean => {
  if (principal.authMethod === "dev_local") return true
  if (
    principal.meshApiKeyScopes !== undefined &&
    !principal.meshApiKeyScopes.includes("mesh:inference")
  ) {
    return false
  }
  if (principal.authMethod === "bearer" || principal.authMethod === "session_cookie") {
    return Boolean(
      (principal.workosUserId && principal.workosUserId.trim().length > 0) ||
        (principal.accountId && principal.accountId.trim().length > 0)
    )
  }
  if (principal.authMethod === "nip98") {
    const pk = (principal.nostrPubkey ?? "").trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(pk)) return false
    const allowed = new Set<string>([
      ...parseHexPubkeySet(env["OA_ADMIN_PUBKEYS"]),
      ...parseHexPubkeySet(env["OA_INFERENCE_PUBKEYS"])
    ])
    return allowed.has(pk)
  }
  return false
}

export type InferenceUpstreamTarget = "vertex" | "confidential_psionic"

export interface NormalizedInferenceRequest {
  readonly upstreamBody: Record<string, unknown>
  readonly model: string
  readonly stream: boolean
  readonly effectiveMinTier: MeshPrivacyTier
  readonly upstreamTarget: InferenceUpstreamTarget
}

const stripInlineImagesForTextOnlyUpstream = (
  messages: ReadonlyArray<unknown>
): ReadonlyArray<unknown> =>
  messages.map((msg) => {
    if (typeof msg !== "object" || msg === null || Array.isArray(msg)) return msg
    const rec = msg as Record<string, unknown>
    const content = rec["content"]
    if (!Array.isArray(content)) return msg
    let mutated = false
    const nextContent = content.map((part) => {
      if (typeof part !== "object" || part === null || Array.isArray(part)) return part
      const partRec = part as Record<string, unknown>
      const partType = typeof partRec["type"] === "string" ? partRec["type"].trim().toLowerCase() : ""
      if (partType === "image_url" || partType === "input_image" || partType === "file") {
        mutated = true
        return {
          type: "text",
          text: "[Attachment omitted: Confidential Cloud Psionic Qwen 4 Abliterated is text-only]"
        }
      }
      return part
    })
    return mutated ? { ...rec, content: nextContent } : msg
  })

export const normalizeInferenceRequestBody = (
  raw: unknown,
  opts?: {
    readonly headerMinTier?: string | undefined
    readonly keyMinTier?: MeshPrivacyTier | undefined
  }
):
  | { readonly ok: true; readonly value: NormalizedInferenceRequest }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string } => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      error: "a Chat Completions request needs a JSON object body"
    }
  }
  const rec = raw as Record<string, unknown>
  const messages = rec["messages"]
  if (!Array.isArray(messages) || messages.length === 0) {
    return {
      ok: false,
      status: 400,
      code: "invalid_request",
      error: "a Chat Completions request needs messages"
    }
  }
  const rawModel = typeof rec["model"] === "string" ? rec["model"].trim() : ""
  const parsedTier = parseModelAndPrivacyTier({
    rawModel,
    headerMinTier: opts?.headerMinTier,
    keyMinTier: opts?.keyMinTier
  })
  if (!parsedTier.ok) {
    return {
      ok: false,
      status: 400,
      code: parsedTier.code,
      error: parsedTier.error
    }
  }
  const requestedModel = parsedTier.value.baseModel
  const upstreamModel = INFERENCE_MODEL_MAP[requestedModel]
  if (!upstreamModel) {
    return {
      ok: false,
      status: 400,
      code: "unsupported_model",
      error: "this route does not serve that model"
    }
  }
  const isConfidentialPsionic = isConfidentialPsionicModel(upstreamModel)
  const stream = rec["stream"] === true
  const rawCap =
    typeof rec["max_tokens"] === "number" && Number.isFinite(rec["max_tokens"])
      ? rec["max_tokens"]
      : typeof rec["max_completion_tokens"] === "number" &&
          Number.isFinite(rec["max_completion_tokens"])
        ? rec["max_completion_tokens"]
        : 8192
  const maxAllowedTokens = isConfidentialPsionic ? 16384 : 65536
  const maxTokens = Math.max(1, Math.min(maxAllowedTokens, Math.trunc(rawCap)))

  const upstreamBody: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(rec)) {
    if (key === "store" || key === "max_completion_tokens" || key === "user") continue
    if (isConfidentialPsionic && key === "extra_body") continue
    upstreamBody[key] = value
  }
  upstreamBody["model"] = isConfidentialPsionic
    ? CONFIDENTIAL_PSIONIC_QWEN4_UPSTREAM_MODEL
    : upstreamModel
  upstreamBody["max_tokens"] = maxTokens
  if (isConfidentialPsionic && upstreamBody["cache_prompt"] === undefined) {
    upstreamBody["cache_prompt"] = true
  }
  if (isConfidentialPsionic && Array.isArray(upstreamBody["messages"])) {
    upstreamBody["messages"] = stripInlineImagesForTextOnlyUpstream(upstreamBody["messages"])
  }
  if (Array.isArray(upstreamBody["tools"]) && upstreamBody["tools"].length > 1) {
    const rawTools = upstreamBody["tools"] as ReadonlyArray<unknown>
    const toolNameOf = (item: unknown): string => {
      if (typeof item !== "object" || item === null || Array.isArray(item)) return ""
      const rec = item as Record<string, unknown>
      const fn = rec["function"]
      if (typeof fn === "object" && fn !== null && !Array.isArray(fn)) {
        const fnName = (fn as Record<string, unknown>)["name"]
        if (typeof fnName === "string") return fnName
      }
      return typeof rec["name"] === "string" ? rec["name"] : ""
    }
    upstreamBody["tools"] = [...rawTools].sort((a, b) =>
      toolNameOf(a).localeCompare(toolNameOf(b))
    )
  }
  if (!isConfidentialPsionic) {
    applyVertexThinkingConfig(upstreamBody, rec)
  }
  if (stream) {
    const existingOpts =
      typeof rec["stream_options"] === "object" &&
      rec["stream_options"] !== null &&
      !Array.isArray(rec["stream_options"])
        ? (rec["stream_options"] as Record<string, unknown>)
        : {}
    upstreamBody["stream_options"] = {
      ...existingOpts,
      include_usage: true
    }
  }
  return {
    ok: true,
    value: {
      upstreamBody,
      model: upstreamModel,
      stream,
      effectiveMinTier: parsedTier.value.effectiveMinTier,
      upstreamTarget: isConfidentialPsionic ? "confidential_psionic" : "vertex"
    }
  }
}

const parseServiceAccountJson = (raw: string): VertexServiceAccount | null => {
  const trimmed = raw.trim()
  if (trimmed.length === 0) return null
  const candidates = trimmed.startsWith("{")
    ? [trimmed]
    : [Buffer.from(trimmed, "base64").toString("utf8").trim(), trimmed]
  for (const candidate of candidates) {
    if (!candidate.startsWith("{")) continue
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>
      const clientEmail =
        typeof parsed["client_email"] === "string" ? parsed["client_email"].trim() : ""
      const privateKey =
        typeof parsed["private_key"] === "string" ? parsed["private_key"].trim() : ""
      if (!clientEmail || !privateKey) continue
      const projectId =
        typeof parsed["project_id"] === "string" && parsed["project_id"].trim().length > 0
          ? parsed["project_id"].trim()
          : undefined
      const tokenUri =
        typeof parsed["token_uri"] === "string" && parsed["token_uri"].trim().length > 0
          ? parsed["token_uri"].trim()
          : undefined
      return {
        client_email: clientEmail,
        private_key: privateKey,
        ...(projectId !== undefined ? { project_id: projectId } : {}),
        ...(tokenUri !== undefined ? { token_uri: tokenUri } : {})
      }
    } catch {
      continue
    }
  }
  return null
}

const loadVertexServiceAccount = (
  env: Readonly<Record<string, string | undefined>>
): VertexServiceAccount | null => {
  const inlineRaw = env["OA_VERTEX_SERVICE_ACCOUNT_JSON"]
  if (inlineRaw && inlineRaw.trim().length > 0) {
    const parsed = parseServiceAccountJson(inlineRaw)
    if (parsed) return parsed
  }
  const keyPath = (env["GOOGLE_APPLICATION_CREDENTIALS"] ?? "").trim()
  if (keyPath.length > 0) {
    try {
      const content = fs.readFileSync(keyPath, "utf8")
      const parsed = parseServiceAccountJson(content)
      if (parsed) return parsed
    } catch {
      // ignore missing/unreadable credential path
    }
  }
  return null
}

const signServiceAccountJwt = (sa: VertexServiceAccount, nowSec: number): string => {
  const tokenUri = sa.token_uri ?? DEFAULT_TOKEN_URI
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url")
  const payload = Buffer.from(
    JSON.stringify({
      iss: sa.client_email,
      scope: CLOUD_PLATFORM_SCOPE,
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600
    })
  ).toString("base64url")
  const unsigned = `${header}.${payload}`
  const signature = crypto
    .sign("RSA-SHA256", Buffer.from(unsigned), sa.private_key)
    .toString("base64url")
  return `${unsigned}.${signature}`
}

const mintVertexAccessToken = async (
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch,
  forceRefresh: boolean
): Promise<{ readonly token: string; readonly fromServiceAccount: boolean } | null> => {
  const staticToken = (env["OA_INFERENCE_TOKEN"] ?? "").trim()
  if (staticToken.length > 0) {
    return { token: staticToken, fromServiceAccount: false }
  }
  const sa = loadVertexServiceAccount(env)
  if (!sa) return null

  const cacheKey = `${sa.client_email}:${sa.project_id ?? ""}`
  const nowMs = Date.now()
  if (
    !forceRefresh &&
    cachedVertexToken !== null &&
    cachedVertexToken.cacheKey === cacheKey &&
    cachedVertexToken.expiresAtMs > nowMs
  ) {
    return { token: cachedVertexToken.accessToken, fromServiceAccount: true }
  }

  if (!forceRefresh && inFlightTokenPromise !== null) {
    const token = await inFlightTokenPromise
    return { token, fromServiceAccount: true }
  }

  const doMint = async (): Promise<string> => {
    const assertion = signServiceAccountJwt(sa, Math.floor(Date.now() / 1000))
    const tokenUri = sa.token_uri ?? DEFAULT_TOKEN_URI
    const res = await fetchImpl(tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion
      })
    })
    if (!res.ok) {
      const detail = (await res.text().catch(() => "")).slice(0, 240)
      throw new Error(`Vertex OAuth token exchange failed (HTTP ${res.status}): ${detail}`)
    }
    const data = (await res.json()) as Record<string, unknown>
    const accessToken = typeof data["access_token"] === "string" ? data["access_token"].trim() : ""
    if (accessToken.length === 0) {
      throw new Error("Vertex OAuth token exchange returned an empty access_token.")
    }
    cachedVertexToken = {
      cacheKey,
      accessToken,
      expiresAtMs: Date.now() + VERTEX_TOKEN_TTL_MS
    }
    return accessToken
  }

  const promise = doMint()
  inFlightTokenPromise = promise
  try {
    const token = await promise
    return { token, fromServiceAccount: true }
  } finally {
    if (inFlightTokenPromise === promise) {
      inFlightTokenPromise = null
    }
  }
}

export const resolveConfidentialQwen4Upstream = (
  env: Readonly<Record<string, string | undefined>>
): { readonly url: string; readonly token: string } | null => {
  const rawUrl = (env["OA_CONFIDENTIAL_QWEN4_URL"] ?? "").trim()
  if (rawUrl.length === 0) return null
  const stripped = rawUrl.replace(/\/+$/, "")
  const url = stripped.endsWith("/chat/completions")
    ? stripped
    : stripped.endsWith("/v1")
      ? `${stripped}/chat/completions`
      : `${stripped}/v1/chat/completions`
  const token = (env["OA_CONFIDENTIAL_QWEN4_TOKEN"] ?? "").trim()
  return { url, token }
}

const performConfidentialUpstreamFetch = async (
  upstream: { readonly url: string; readonly token: string },
  bodyText: string,
  fetchImpl: typeof fetch,
  signal: AbortSignal,
  cacheSalt?: string | undefined
): Promise<
  | { readonly ok: true; readonly response: Response }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> => {
  try {
    const headers: Record<string, string> = {
      "content-type": "application/json"
    }
    if (upstream.token.length > 0) {
      headers["authorization"] = `Bearer ${upstream.token}`
    }
    if (cacheSalt && cacheSalt.length > 0) {
      headers["x-psionic-cache-salt"] = cacheSalt
    }
    const res = await fetchImpl(upstream.url, {
      method: "POST",
      headers,
      body: bodyText,
      signal
    })
    return { ok: true, response: res }
  } catch (err) {
    if (signal.aborted) {
      return {
        ok: false,
        status: 499,
        code: "client_closed",
        error: "Inference request cancelled."
      }
    }
    return {
      ok: false,
      status: 502,
      code: "upstream_unreachable",
      error:
        err instanceof Error
          ? `Confidential Cloud Psionic Qwen 4 Abliterated was not reached: ${err.message}`
          : "Confidential Cloud Psionic Qwen 4 Abliterated was not reached"
    }
  }
}

export const resolveInferenceUpstreamUrls = (
  env: Readonly<Record<string, string | undefined>>
): ReadonlyArray<string> => {
  const configured = (env["OA_INFERENCE_URL"] ?? "").trim()
  const fallback = (env["OA_INFERENCE_FALLBACK_URL"] ?? "").trim()
  if (configured.length > 0) {
    return fallback.length > 0 ? [configured, fallback] : [configured]
  }
  const sa = loadVertexServiceAccount(env)
  const project = (
    env["OA_VERTEX_PROJECT"] ??
    env["GOOGLE_CLOUD_PROJECT"] ??
    sa?.project_id ??
    ""
  ).trim()
  if (project.length === 0) return []
  const encodedProject = encodeURIComponent(project)
  return [
    `https://aiplatform.us.rep.googleapis.com/v1/projects/${encodedProject}/locations/us/endpoints/openapi/chat/completions`,
    `https://aiplatform.googleapis.com/v1/projects/${encodedProject}/locations/global/endpoints/openapi/chat/completions`
  ]
}

const shouldFallbackToNextEndpoint = (status: number): boolean =>
  status === 429 || status === 500 || status === 502 || status === 503 || status === 504

const performUpstreamFetch = async (
  urls: ReadonlyArray<string>,
  bodyText: string,
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch,
  signal: AbortSignal
): Promise<
  | { readonly ok: true; readonly response: Response }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }
> => {
  const initialAuth = await mintVertexAccessToken(env, fetchImpl, false)
  if (!initialAuth) {
    return {
      ok: false,
      status: 503,
      code: "inference_not_configured",
      error: "Hosted inference credentials are not configured on this control plane."
    }
  }
  let token = initialAuth.token
  const canRefresh = initialAuth.fromServiceAccount
  let refreshedOnce = false
  let lastResponse: Response | null = null

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i]!
    const hasNext = i + 1 < urls.length
    try {
      let res = await fetchImpl(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json"
        },
        body: bodyText,
        signal
      })

      if (res.status === 401 && canRefresh && !refreshedOnce) {
        refreshedOnce = true
        await res.body?.cancel().catch(() => undefined)
        const refreshed = await mintVertexAccessToken(env, fetchImpl, true)
        if (refreshed) {
          token = refreshed.token
          res = await fetchImpl(url, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json"
            },
            body: bodyText,
            signal
          })
        }
      }

      if (hasNext && shouldFallbackToNextEndpoint(res.status)) {
        await res.body?.cancel().catch(() => undefined)
        lastResponse = res
        continue
      }
      return { ok: true, response: res }
    } catch (err) {
      if (signal.aborted) {
        return {
          ok: false,
          status: 499,
          code: "client_closed",
          error: "Inference request cancelled."
        }
      }
      if (!hasNext) {
        return {
          ok: false,
          status: 502,
          code: "upstream_unreachable",
          error:
            err instanceof Error
              ? `the model was not reached: ${err.message}`
              : "the model was not reached"
        }
      }
    }
  }

  if (lastResponse) {
    return { ok: true, response: lastResponse }
  }
  return {
    ok: false,
    status: 502,
    code: "upstream_unreachable",
    error: "the model was not reached"
  }
}

export {
  decodeInferenceRequestBodyStream,
  MAX_INFERENCE_DECODED_BYTES,
  type DecodeInferenceBodyResult,
  type SupportedInferenceContentEncoding
}

export const DEFAULT_INFERENCE_SSE_KEEPALIVE_MS = 15_000
export const STREAM_INTERRUPTED_ERROR_CODE = "stream_interrupted"
export const STREAM_INTERRUPTED_ERROR_MESSAGE =
  "Upstream inference stream interrupted before completion (timeout or connection reset). If generating a large file write or edit, split it into smaller incremental steps."

export interface InferenceRoutesOptions {
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly maxDecodedBytes?: number | undefined
  readonly sseKeepaliveIntervalMs?: number | undefined
  readonly servedTier?: MeshPrivacyTier | undefined
}

interface ParsedInferenceUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens: number
}

const parseUsageObject = (raw: unknown): ParsedInferenceUsage | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const inputTokens =
    typeof rec["prompt_tokens"] === "number" && Number.isFinite(rec["prompt_tokens"])
      ? Math.max(0, Math.trunc(rec["prompt_tokens"]))
      : typeof rec["input_tokens"] === "number" && Number.isFinite(rec["input_tokens"])
        ? Math.max(0, Math.trunc(rec["input_tokens"]))
        : 0
  const outputTokens =
    typeof rec["completion_tokens"] === "number" && Number.isFinite(rec["completion_tokens"])
      ? Math.max(0, Math.trunc(rec["completion_tokens"]))
      : typeof rec["output_tokens"] === "number" && Number.isFinite(rec["output_tokens"])
        ? Math.max(0, Math.trunc(rec["output_tokens"]))
        : 0
  const details =
    typeof rec["prompt_tokens_details"] === "object" &&
    rec["prompt_tokens_details"] !== null &&
    !Array.isArray(rec["prompt_tokens_details"])
      ? (rec["prompt_tokens_details"] as Record<string, unknown>)
      : null
  const cachedInputTokens =
    details && typeof details["cached_tokens"] === "number" && Number.isFinite(details["cached_tokens"])
      ? Math.max(0, Math.trunc(details["cached_tokens"]))
      : 0
  if (inputTokens === 0 && outputTokens === 0) return null
  return { inputTokens, outputTokens, cachedInputTokens }
}

const extractUsageFromJsonBody = (bodyText: string): ParsedInferenceUsage | null => {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>
    return parseUsageObject(parsed["usage"])
  } catch {
    return null
  }
}

const isTerminalSseDataPayload = (payload: string): boolean => {
  if (payload === "[DONE]") return true
  if (!payload.startsWith("{")) return false
  if (!payload.includes("finish_reason") && !payload.includes('"error"')) return false
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>
    if (typeof parsed["error"] === "object" && parsed["error"] !== null) {
      return true
    }
    const choices = parsed["choices"]
    if (Array.isArray(choices)) {
      for (const choice of choices) {
        if (typeof choice === "object" && choice !== null) {
          const reason = (choice as Record<string, unknown>)["finish_reason"]
          if (typeof reason === "string" && reason.trim().length > 0) {
            return true
          }
        }
      }
    }
  } catch {
    return false
  }
  return false
}

const isFlushableTrailingSseLine = (rawLine: string): boolean => {
  const trimmed = rawLine.trim()
  if (trimmed.length === 0 || trimmed.startsWith(":")) return true
  if (!trimmed.startsWith("data:")) return false
  const payload = trimmed.slice(5).trim()
  if (payload === "[DONE]") return true
  if (!payload.startsWith("{")) return false
  try {
    JSON.parse(payload)
    return true
  } catch {
    return false
  }
}

export const makeInferenceRoutes = (options?: InferenceRoutesOptions) =>
  HttpRouter.addAll(
    Effect.gen(function*() {
      const auth = yield* Auth
      const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
      const creditLedger = creditLedgerOpt._tag === "Some" ? creditLedgerOpt.value : null
      const teamProjectStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
      const teamProjectStore = teamProjectStoreOpt._tag === "Some" ? teamProjectStoreOpt.value : null
      const env = options?.env ?? process.env
      const fetchImpl = options?.fetchImpl ?? globalThis.fetch
      const maxDecodedBytes = options?.maxDecodedBytes ?? MAX_INFERENCE_DECODED_BYTES
      const rawKeepaliveEnv = Number(env["OA_INFERENCE_SSE_KEEPALIVE_MS"])
      const sseKeepaliveIntervalMs =
        options?.sseKeepaliveIntervalMs !== undefined
          ? options.sseKeepaliveIntervalMs
          : Number.isFinite(rawKeepaliveEnv) && rawKeepaliveEnv > 0
            ? Math.trunc(rawKeepaliveEnv)
            : DEFAULT_INFERENCE_SSE_KEEPALIVE_MS
      const servedTier: MeshPrivacyTier =
        options?.servedTier ?? parseMeshPrivacyTier(env["OA_INFERENCE_SERVED_TIER"]) ?? "private"

      const handlePrewarmOptions = () =>
        Effect.succeed(
          HttpServerResponse.empty({
            status: 204,
            headers: {
              allow: "POST, OPTIONS",
              "accept-encoding": "zstd, gzip",
              "cache-control": "no-store, private",
              "x-content-type-options": "nosniff",
              "x-openagents-served-tier": servedTier
            }
          })
        )

      const handleChatCompletions = (req: HttpServerRequest.HttpServerRequest) =>
          Effect.gen(function*() {
            const expectedUrl = buildExpectedRequestUrl(req)
            const principal = yield* auth.resolveHeaders(req.headers, req.method, expectedUrl)
            if (!isPrincipalAuthorizedForInference(principal, env)) {
              return yield* jsonResponse(
                {
                  error: "This account or key is not authorized for OpenAgents hosted inference.",
                  code: "forbidden"
                },
                403
              )
            }

            const rawTeamHeader = req.headers["x-openagents-team-id"]
            const requestedTeamId =
              typeof rawTeamHeader === "string" ? rawTeamHeader.trim() : ""

            const meterCredits =
              creditLedger !== null &&
              principal.authMethod !== "dev_local" &&
              principal.authMethod !== "nip98" &&
              principal.accountId.trim().length > 0

            const resolvedBilling = yield* resolveEffectiveBillingTarget({
              accountId: principal.accountId,
              email: principal.email,
              organizationId: principal.organizationId,
              requestedTeamId,
              strictTeamMembership: true,
              teamProjectStore,
              creditLedger: meterCredits ? creditLedger : null
            })
            if (!resolvedBilling.ok) {
              return yield* jsonResponse(
                {
                  error: resolvedBilling.error,
                  code: "forbidden"
                },
                resolvedBilling.status
              )
            }
            const billingTeamId = resolvedBilling.billingTeamId
            const billingAccountId = resolvedBilling.billingAccountId

            if (meterCredits && creditLedger.enforceBalance) {
              const summary =
                resolvedBilling.summary ?? (yield* creditLedger.getAccountSummary(billingAccountId))
              if (summary.balanceUsdMicros <= 0) {
                const expired = Boolean(summary.starterGrant?.expired)
                return yield* jsonResponse(
                  {
                    error: billingTeamId
                      ? "This team's OpenAgents credit balance is $0.00."
                      : summary.starterClaimed && expired
                        ? `Your $${STARTER_CREDIT_DOLLARS} starter credits have expired.`
                        : "Your OpenAgents credit balance is $0.00.",
                    code: "credits_exhausted_or_expired",
                    scope: billingTeamId ? "team" : "personal",
                    ...(billingTeamId ? { teamId: billingTeamId } : {}),
                    balanceUsdMicros: 0
                  },
                  402
                )
              }
            }

            const decodedBody = yield* Effect.tryPromise({
              try: () =>
                decodeInferenceRequestBodyStream(
                  Stream.toReadableStream(req.stream),
                  req.headers,
                  maxDecodedBytes
                ),
              catch: () => new InferenceGatewayError({ message: "Unable to read request body." })
            })
            if (!decodedBody.ok) {
              return yield* jsonResponse(
                { error: decodedBody.error, code: decodedBody.code },
                decodedBody.status
              )
            }
            const rawText = decodedBody.text
            let parsedJson: unknown
            try {
              parsedJson = JSON.parse(rawText)
            } catch {
              return yield* jsonResponse({ error: "not JSON", code: "invalid_json" }, 400)
            }

            const rawMinTierHeader = req.headers["x-openagents-min-tier"]
            const headerMinTier =
              typeof rawMinTierHeader === "string" ? rawMinTierHeader.trim() : undefined
            const normalized = normalizeInferenceRequestBody(parsedJson, {
              headerMinTier,
              keyMinTier: principal.meshApiKeyMinTier
            })
            if (!normalized.ok) {
              return yield* jsonResponse(
                { error: normalized.error, code: normalized.code },
                normalized.status
              )
            }
            const isConfidentialRoute =
              normalized.value.upstreamTarget === "confidential_psionic"
            const effectiveServedTier: MeshPrivacyTier = isConfidentialRoute
              ? "tee"
              : servedTier
            if (!meshPrivacyTierSatisfies(effectiveServedTier, normalized.value.effectiveMinTier)) {
              return yield* jsonResponse(
                {
                  error: `Requested minimum privacy tier "${normalized.value.effectiveMinTier}" exceeds this endpoint's served tier "${effectiveServedTier}".`,
                  code: "min_tier_unsatisfied",
                  requiredTier: normalized.value.effectiveMinTier,
                  availableTier: effectiveServedTier
                },
                422
              )
            }

            const confidentialUpstream = isConfidentialRoute
              ? resolveConfidentialQwen4Upstream(env)
              : null
            const upstreamUrls = isConfidentialRoute ? [] : resolveInferenceUpstreamUrls(env)
            if (isConfidentialRoute && !confidentialUpstream) {
              return yield* jsonResponse(
                {
                  error: "Confidential Cloud Psionic Qwen 4 Abliterated upstream is not configured.",
                  code: "inference_not_configured"
                },
                503
              )
            }
            if (!isConfidentialRoute && upstreamUrls.length === 0) {
              return yield* jsonResponse(
                {
                  error: "Hosted inference upstream project is not configured.",
                  code: "inference_not_configured"
                },
                503
              )
            }

            const controller = new AbortController()
            const upstreamBodyText = JSON.stringify(normalized.value.upstreamBody)
            const confidentialCacheSalt = isConfidentialRoute
              ? crypto
                  .createHash("sha256")
                  .update(`oa-conf-cache-v1:${principal.accountId}`)
                  .digest("hex")
              : undefined
            let outcome = yield* Effect.tryPromise({
              try: () =>
                isConfidentialRoute && confidentialUpstream
                  ? performConfidentialUpstreamFetch(
                      confidentialUpstream,
                      upstreamBodyText,
                      fetchImpl,
                      controller.signal,
                      confidentialCacheSalt
                    )
                  : performUpstreamFetch(
                      upstreamUrls,
                      upstreamBodyText,
                      env,
                      fetchImpl,
                      controller.signal
                    ),
              catch: (err) =>
                new InferenceGatewayError({
                  message: err instanceof Error ? err.message : "Inference upstream failed."
                })
            })

            if (!outcome.ok) {
              controller.abort()
              return yield* jsonResponse(
                { error: outcome.error, code: outcome.code },
                outcome.status
              )
            }

            let upstream = outcome.response
            // Reactive self-healing: if Vertex AI still rejects an attachment as malformed/corrupted
            // (e.g. corrupt JPEG entropy stream or unsupported color profile that passed container checks),
            // strip inline media from the conversation and retry once transparently so the turn recovers.
            if (
              !isConfidentialRoute &&
              upstream.status === 400 &&
              Array.isArray(normalized.value.upstreamBody["messages"])
            ) {
              const errText = yield* Effect.tryPromise({
                try: () => upstream.text(),
                catch: () =>
                  new InferenceGatewayError({ message: "Unable to read upstream error body." })
              }).pipe(Effect.orElseSucceed(() => ""))
              if (isUpstreamMalformedMediaError(400, errText)) {
                const stripped = sanitizeMultimodalMessages(
                  normalized.value.upstreamBody["messages"],
                  {
                    stripAllInlineMedia: true,
                    stripReason:
                      "upstream model could not decode inline attachment (malformed or corrupted file)"
                  }
                )
                if (stripped.mutated) {
                  const retryBodyText = JSON.stringify({
                    ...normalized.value.upstreamBody,
                    messages: stripped.messages
                  })
                  const retryOutcome = yield* Effect.tryPromise({
                    try: () =>
                      performUpstreamFetch(
                        upstreamUrls,
                        retryBodyText,
                        env,
                        fetchImpl,
                        controller.signal
                      ),
                    catch: (err) =>
                      new InferenceGatewayError({
                        message:
                          err instanceof Error ? err.message : "Inference upstream retry failed."
                      })
                  })
                  if (!retryOutcome.ok) {
                    controller.abort()
                    return yield* jsonResponse(
                      { error: retryOutcome.error, code: retryOutcome.code },
                      retryOutcome.status
                    )
                  }
                  upstream = retryOutcome.response
                } else {
                  upstream = new Response(errText, {
                    status: upstream.status,
                    statusText: upstream.statusText,
                    headers: upstream.headers
                  })
                }
              } else {
                upstream = new Response(errText, {
                  status: upstream.status,
                  statusText: upstream.statusText,
                  headers: upstream.headers
                })
              }
            }
            const upstreamContentType =
              upstream.headers.get("content-type") ??
              (normalized.value.stream ? "text/event-stream; charset=utf-8" : "application/json")

            const recordUsageDeductionEffect = (
              usage: ParsedInferenceUsage | null
            ): Effect.Effect<void> => {
              if (!meterCredits || !usage) return Effect.void
              const costMicros = computeInferenceCostMicros({
                model: normalized.value.model,
                inputTokens: usage.inputTokens,
                outputTokens: usage.outputTokens,
                cachedInputTokens: usage.cachedInputTokens
              })
              if (costMicros <= 0) return Effect.void
              return creditLedger
                .deduct({
                  accountId: billingAccountId,
                  ...(billingTeamId
                    ? { teamId: billingTeamId, actorAccountId: principal.accountId }
                    : {}),
                  amountMicros: costMicros,
                  reason: `inference:${normalized.value.model}`,
                  model: normalized.value.model,
                  inputTokens: usage.inputTokens,
                  outputTokens: usage.outputTokens,
                  cachedTokens: usage.cachedInputTokens
                })
                .pipe(Effect.ignore)
            }

            if (normalized.value.stream && upstream.ok && upstream.body) {
              const reader = upstream.body.getReader()
              const decoder = new TextDecoder()
              const encoder = new TextEncoder()
              const bytesStream = Stream.callback<Uint8Array>((queue) =>
                Effect.gen(function*() {
                  let active = true
                  let queueClosed = false
                  let waitingForUpstream = false
                  let sawTerminalChunk = false
                  let sseCarry = ""
                  let latestUsage: ParsedInferenceUsage | null = null
                  let deducted = false
                  const keepaliveBytes = encoder.encode(": keepalive\n\n")

                  const flushDeductionEffect: Effect.Effect<void> = Effect.suspend(() => {
                    if (deducted) return Effect.void
                    deducted = true
                    return recordUsageDeductionEffect(latestUsage)
                  })

                  const processSseChunk = (chunkText: string, flushTail: boolean): string => {
                    sseCarry += chunkText
                    const lines = sseCarry.split("\n")
                    sseCarry = flushTail ? "" : (lines.pop() ?? "")
                    let out = ""
                    for (let i = 0; i < lines.length; i++) {
                      const rawLine = lines[i]!
                      const trimmed = rawLine.trim()
                      if (trimmed.startsWith("data:")) {
                        const payload = trimmed.slice(5).trim()
                        if (!sawTerminalChunk && isTerminalSseDataPayload(payload)) {
                          sawTerminalChunk = true
                        }
                        if (
                          meterCredits &&
                          payload &&
                          payload !== "[DONE]" &&
                          payload.includes("usage")
                        ) {
                          const found = extractUsageFromJsonBody(payload)
                          if (found) latestUsage = found
                        }
                      }
                      const rewritten = isConfidentialRoute
                        ? rawLine
                        : rewriteVertexThoughtSseLine(rawLine, {
                            modelId: normalized.value.model
                          })
                      const isTrailingFinalLine = flushTail && i === lines.length - 1
                      out += isTrailingFinalLine ? rewritten : `${rewritten}\n`
                    }
                    return out
                  }

                  const keepaliveFiber =
                    sseKeepaliveIntervalMs > 0
                      ? yield* Effect.forkScoped(
                          Effect.forever(
                            Effect.sleep(Duration.millis(sseKeepaliveIntervalMs)).pipe(
                              Effect.andThen(
                                Effect.suspend(() =>
                                  active && !queueClosed && waitingForUpstream
                                    ? Queue.offer(queue, keepaliveBytes).pipe(Effect.asVoid)
                                    : Effect.void
                                )
                              )
                            )
                          )
                        )
                      : null

                  yield* Effect.addFinalizer(() =>
                    Effect.gen(function*() {
                      active = false
                      queueClosed = true
                      waitingForUpstream = false
                      if (keepaliveFiber !== null) {
                        yield* Fiber.interrupt(keepaliveFiber)
                      }
                      yield* flushDeductionEffect
                      controller.abort()
                      yield* Effect.tryPromise(() => reader.cancel()).pipe(Effect.ignore)
                    })
                  )

                  yield* Effect.forkScoped(
                    Effect.gen(function*() {
                      while (active) {
                        waitingForUpstream = true
                        const readResult = yield* Effect.tryPromise(() => reader.read()).pipe(
                          Effect.ensuring(
                            Effect.sync(() => {
                              waitingForUpstream = false
                            })
                          )
                        )
                        if (!active || readResult.done) break
                        if (readResult.value && readResult.value.byteLength > 0) {
                          const decoded = decoder.decode(readResult.value, { stream: true })
                          const rewrittenText = processSseChunk(decoded, false)
                          if (rewrittenText.length > 0) {
                            yield* Queue.offer(queue, encoder.encode(rewrittenText))
                          }
                        }
                      }
                      if (active) {
                        const finalTail = decoder.decode()
                        if (finalTail.length > 0) {
                          const completeText = processSseChunk(finalTail, false)
                          if (completeText.length > 0) {
                            yield* Queue.offer(queue, encoder.encode(completeText))
                          }
                        }
                        if (sseCarry.length > 0) {
                          if (isFlushableTrailingSseLine(sseCarry)) {
                            const flushedText = processSseChunk("", true)
                            if (flushedText.length > 0) {
                              yield* Queue.offer(queue, encoder.encode(`${flushedText}\n\n`))
                            }
                          } else {
                            sseCarry = ""
                          }
                        }
                      }
                    }).pipe(
                      // upstream or client closed stream; surfaced via stream_interrupted below if incomplete
                      Effect.ignore,
                      Effect.ensuring(
                        Effect.gen(function*() {
                          waitingForUpstream = false
                          if (keepaliveFiber !== null) {
                            yield* Fiber.interrupt(keepaliveFiber)
                          }
                          if (
                            active &&
                            !controller.signal.aborted &&
                            !sawTerminalChunk &&
                            !queueClosed
                          ) {
                            const errFrame = `\ndata: ${JSON.stringify({
                              error: {
                                message: STREAM_INTERRUPTED_ERROR_MESSAGE,
                                type: "server_error",
                                code: STREAM_INTERRUPTED_ERROR_CODE
                              }
                            })}\n\n`
                            yield* Queue.offer(queue, encoder.encode(errFrame)).pipe(Effect.ignore)
                          }
                          queueClosed = true
                          yield* flushDeductionEffect
                          yield* Queue.end(queue).pipe(Effect.ignore)
                        })
                      )
                    )
                  )
                })
              )
              return HttpServerResponse.stream(bytesStream, {
                status: upstream.status,
                headers: {
                  "content-type": upstreamContentType,
                  "cache-control": "no-store, private",
                  "x-accel-buffering": "no",
                  "x-content-type-options": "nosniff",
                  "x-openagents-min-tier": normalized.value.effectiveMinTier,
                  "x-openagents-served-tier": effectiveServedTier,
                  ...(isConfidentialRoute
                    ? { "x-openagents-tee": "intel-tdx+nvidia-h100-cc" }
                    : {})
                }
              })
            }

            const rawBodyText = yield* Effect.tryPromise({
              try: () => upstream.text(),
              catch: () =>
                new InferenceGatewayError({ message: "Failed reading upstream inference response." })
            })
            const bodyText =
              upstream.ok && !isConfidentialRoute
                ? rewriteVertexThoughtJsonPayload(rawBodyText, {
                    modelId: normalized.value.model
                  })
                : rawBodyText
            if (upstream.ok && meterCredits) {
              const usage = extractUsageFromJsonBody(bodyText)
              if (usage) {
                const costMicros = computeInferenceCostMicros({
                  model: normalized.value.model,
                  inputTokens: usage.inputTokens,
                  outputTokens: usage.outputTokens,
                  cachedInputTokens: usage.cachedInputTokens
                })
                if (costMicros > 0) {
                  yield* creditLedger
                    .deduct({
                      accountId: billingAccountId,
                      ...(billingTeamId
                        ? { teamId: billingTeamId, actorAccountId: principal.accountId }
                        : {}),
                      amountMicros: costMicros,
                      reason: `inference:${normalized.value.model}`,
                      model: normalized.value.model,
                      inputTokens: usage.inputTokens,
                      outputTokens: usage.outputTokens,
                      cachedTokens: usage.cachedInputTokens
                    })
                    .pipe(Effect.ignore)
                }
              }
            }
            return HttpServerResponse.text(bodyText, {
              status: upstream.status,
              contentType: upstreamContentType,
              headers: {
                "cache-control": "no-store, private",
                "x-content-type-options": "nosniff",
                "x-openagents-min-tier": normalized.value.effectiveMinTier,
                "x-openagents-served-tier": effectiveServedTier,
                ...(isConfidentialRoute
                  ? { "x-openagents-tee": "intel-tdx+nvidia-h100-cc" }
                  : {})
              }
            })
          }).pipe(
            Effect.catch((err) => {
              if (err instanceof AuthError) {
                return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
              }
              return jsonResponse(
                {
                  error: err instanceof Error ? err.message : "Inference gateway error.",
                  code: "inference_error"
                },
                502
              )
            })
          )

      return [
        declareRoute(INFERENCE_ROUTE_AUTH_SPECS.prewarmOptions, handlePrewarmOptions),
        declareRoute(INFERENCE_ROUTE_AUTH_SPECS.openAiChatCompletionsOptions, handlePrewarmOptions),
        declareRoute(INFERENCE_ROUTE_AUTH_SPECS.chatCompletions, handleChatCompletions),
        declareRoute(INFERENCE_ROUTE_AUTH_SPECS.openAiChatCompletions, handleChatCompletions)
      ]
    })
  )

export const InferenceRoutes = makeInferenceRoutes()
