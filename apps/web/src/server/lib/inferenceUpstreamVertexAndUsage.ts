/**
 * Vertex OAuth2 Token Minting, Confidential Upstream URL Resolution, and SSE Usage/Frame Parsers (`openagents#14647`).
 */
import crypto from "node:crypto"
import fs from "node:fs"
import { performance } from "node:perf_hooks"
import { Data } from "effect"

export const normalizeChatCompletionsUrl = (rawUrl: string): string => {
  const stripped = rawUrl.trim().replace(/\/+$/, "")
  if (stripped.endsWith("/chat/completions")) return stripped
  if (stripped.endsWith("/v1")) return `${stripped}/chat/completions`
  return `${stripped}/v1/chat/completions`
}

export const deriveBaseOriginEndpoint = (chatCompletionsUrl: string, suffix: string): string => {
  const idx = chatCompletionsUrl.indexOf("/v1/chat/completions")
  if (idx !== -1) return `${chatCompletionsUrl.slice(0, idx)}${suffix}`
  return `${new URL(chatCompletionsUrl).origin}${suffix}`
}

const VERTEX_TOKEN_TTL_MS = 45 * 60 * 1000
const DEFAULT_TOKEN_URI = "https://oauth2.googleapis.com/token"
const CLOUD_PLATFORM_SCOPE = "https://www.googleapis.com/auth/cloud-platform"

class VertexTokenExchangeError extends Data.TaggedError("VertexTokenExchangeError")<{
  readonly message: string
}> {}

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
const monotonicEpochNowMs = (): number => performance.timeOrigin + performance.now()

export const resetInferenceTokenCacheForTests = (): void => {
  cachedVertexToken = null
  inFlightTokenPromise = null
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
      return parseServiceAccountJson(fs.readFileSync(keyPath, "utf8"))
    } catch {
      return null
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

export const resolveVertexProjectId = (
  env: Readonly<Record<string, string | undefined>>
): string => {
  const sa = loadVertexServiceAccount(env)
  return (
    env["OA_VERTEX_PROJECT"] ??
    env["GOOGLE_CLOUD_PROJECT"] ??
    sa?.project_id ??
    ""
  ).trim()
}

export const mintVertexAccessToken = async (
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch,
  forceRefresh: boolean
): Promise<{ readonly token: string; readonly fromServiceAccount: boolean } | null> => {
  const staticToken = (env["OA_INFERENCE_TOKEN"] ?? "").trim()
  if (staticToken.length > 0) return { token: staticToken, fromServiceAccount: false }
  const sa = loadVertexServiceAccount(env)
  if (!sa) return null

  const cacheKey = `${sa.client_email}:${sa.project_id ?? ""}`
  const nowMs = monotonicEpochNowMs()
  if (
    !forceRefresh &&
    cachedVertexToken !== null &&
    cachedVertexToken.cacheKey === cacheKey &&
    cachedVertexToken.expiresAtMs > nowMs
  ) {
    return { token: cachedVertexToken.accessToken, fromServiceAccount: true }
  }
  if (!forceRefresh && inFlightTokenPromise !== null) {
    return { token: await inFlightTokenPromise, fromServiceAccount: true }
  }

  const doMint = async (): Promise<string> => {
    const assertion = signServiceAccountJwt(sa, Math.floor(monotonicEpochNowMs() / 1000))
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
      throw new VertexTokenExchangeError({
        message: `Vertex OAuth token exchange failed (HTTP ${res.status}): ${detail}`
      })
    }
    const data = (await res.json()) as Record<string, unknown>
    const accessToken = typeof data["access_token"] === "string" ? data["access_token"].trim() : ""
    if (accessToken.length === 0) {
      throw new VertexTokenExchangeError({
        message: "Vertex OAuth token exchange returned an empty access_token."
      })
    }
    cachedVertexToken = {
      cacheKey,
      accessToken,
      expiresAtMs: monotonicEpochNowMs() + VERTEX_TOKEN_TTL_MS
    }
    return accessToken
  }

  const promise = doMint()
  inFlightTokenPromise = promise
  try {
    return { token: await promise, fromServiceAccount: true }
  } finally {
    if (inFlightTokenPromise === promise) inFlightTokenPromise = null
  }
}

export const resolveConfidentialQwen4Upstream = (
  env: Readonly<Record<string, string | undefined>>
): { readonly url: string; readonly token: string } | null => {
  const rawUrl = (env["OA_CONFIDENTIAL_QWEN4_URL"] ?? "").trim()
  if (rawUrl.length === 0) return null
  return {
    url: normalizeChatCompletionsUrl(rawUrl),
    token: (env["OA_CONFIDENTIAL_QWEN4_TOKEN"] ?? "").trim()
  }
}

export const cancelResponseBodySafely = async (res: Response): Promise<boolean> => {
  if (!res.body) return false
  try {
    await res.body.cancel()
    return true
  } catch {
    return false
  }
}

export const shouldFallbackToNextEndpoint = (status: number): boolean =>
  status === 429 || status === 500 || status === 502 || status === 503 || status === 504

export const resolveInferenceUpstreamUrls = (
  env: Readonly<Record<string, string | undefined>>
): ReadonlyArray<string> => {
  const configured = (env["OA_INFERENCE_URL"] ?? "").trim()
  const fallback = (env["OA_INFERENCE_FALLBACK_URL"] ?? "").trim()
  if (configured.length > 0) return fallback.length > 0 ? [configured, fallback] : [configured]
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

const deriveVertexBackendId = (url: string, index: number): string => {
  if (url.includes("/locations/us/")) return "vertex-us"
  if (url.includes("/locations/global/")) return "vertex-global"
  return index === 0 ? "vertex-primary" : `vertex-fallback-${index}`
}

export const performUpstreamFetch = async (
  urls: ReadonlyArray<string>,
  bodyText: string,
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl: typeof fetch,
  signal: AbortSignal
): Promise<
  | { readonly ok: true; readonly response: Response; readonly backendId: string }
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
  let lastBackendId = "vertex-primary"

  for (let i = 0; i < urls.length; i++) {
    const url = urls[i]!
    const backendId = deriveVertexBackendId(url, i)
    const hasNext = i + 1 < urls.length
    try {
      let res = await fetchImpl(url, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: bodyText,
        signal
      })

      if (res.status === 401 && canRefresh && !refreshedOnce) {
        refreshedOnce = true
        await cancelResponseBodySafely(res)
        const refreshed = await mintVertexAccessToken(env, fetchImpl, true)
        if (refreshed) {
          token = refreshed.token
          res = await fetchImpl(url, {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: bodyText,
            signal
          })
        }
      }

      if (hasNext && (shouldFallbackToNextEndpoint(res.status) || (res.status === 404 && backendId === "vertex-us"))) {
        await cancelResponseBodySafely(res)
        lastResponse = res
        lastBackendId = backendId
        continue
      }
      return { ok: true, response: res, backendId }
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

  if (lastResponse) return { ok: true, response: lastResponse, backendId: lastBackendId }
  return {
    ok: false,
    status: 502,
    code: "upstream_unreachable",
    error: "the model was not reached"
  }
}

export interface ParsedInferenceUsage {
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cachedInputTokens: number
  /** Thinking / reasoning tokens included inside `outputTokens` (billed at output rate). */
  readonly reasoningTokens?: number | undefined
}

const parseUsageObject = (
  raw: unknown,
  envelope?: Record<string, unknown> | null
): ParsedInferenceUsage | null => {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  const inputTokens =
    typeof rec["prompt_tokens"] === "number" && Number.isFinite(rec["prompt_tokens"])
      ? Math.max(0, Math.trunc(rec["prompt_tokens"]))
      : typeof rec["input_tokens"] === "number" && Number.isFinite(rec["input_tokens"])
        ? Math.max(0, Math.trunc(rec["input_tokens"]))
        : 0
  const rawCompletionTokens =
    typeof rec["completion_tokens"] === "number" && Number.isFinite(rec["completion_tokens"])
      ? Math.max(0, Math.trunc(rec["completion_tokens"]))
      : typeof rec["output_tokens"] === "number" && Number.isFinite(rec["output_tokens"])
        ? Math.max(0, Math.trunc(rec["output_tokens"]))
        : 0
  const totalTokens =
    typeof rec["total_tokens"] === "number" && Number.isFinite(rec["total_tokens"])
      ? Math.max(0, Math.trunc(rec["total_tokens"]))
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
  const completionDetails =
    typeof rec["completion_tokens_details"] === "object" &&
    rec["completion_tokens_details"] !== null &&
    !Array.isArray(rec["completion_tokens_details"])
      ? (rec["completion_tokens_details"] as Record<string, unknown>)
      : typeof rec["output_tokens_details"] === "object" &&
          rec["output_tokens_details"] !== null &&
          !Array.isArray(rec["output_tokens_details"])
        ? (rec["output_tokens_details"] as Record<string, unknown>)
        : null
  const psionicMetrics =
    envelope &&
    typeof envelope["psionic_metrics"] === "object" &&
    envelope["psionic_metrics"] !== null &&
    !Array.isArray(envelope["psionic_metrics"])
      ? (envelope["psionic_metrics"] as Record<string, unknown>)
      : null
  const rawReasoning =
    completionDetails &&
    typeof completionDetails["reasoning_tokens"] === "number" &&
    Number.isFinite(completionDetails["reasoning_tokens"])
      ? completionDetails["reasoning_tokens"]
      : typeof rec["reasoning_tokens"] === "number" && Number.isFinite(rec["reasoning_tokens"])
        ? rec["reasoning_tokens"]
        : typeof rec["thoughtTokens"] === "number" && Number.isFinite(rec["thoughtTokens"])
          ? rec["thoughtTokens"]
          : psionicMetrics &&
              typeof psionicMetrics["think_tokens"] === "number" &&
              Number.isFinite(psionicMetrics["think_tokens"])
            ? psionicMetrics["think_tokens"]
            : 0
  const normalizedReasoning = Math.max(0, Math.trunc(rawReasoning))
  // Vertex OpenAPI `/endpoints/openapi/chat/completions` reports `completion_tokens`
  // excluding `completion_tokens_details.reasoning_tokens` (`total_tokens >= prompt + completion + reasoning`,
  // or omits `completion_tokens` when all output budget went to thinking), whereas OpenAI
  // includes `reasoning_tokens` inside `completion_tokens` (`total_tokens == prompt + completion`).
  const reasoningExcludedFromCompletion =
    normalizedReasoning > 0 &&
    (totalTokens >= inputTokens + rawCompletionTokens + normalizedReasoning ||
      rawCompletionTokens === 0)
  const outputTokens = reasoningExcludedFromCompletion
    ? rawCompletionTokens + normalizedReasoning
    : rawCompletionTokens
  const reasoningTokens = Math.min(outputTokens, normalizedReasoning)
  if (inputTokens === 0 && outputTokens === 0) return null
  return { inputTokens, outputTokens, cachedInputTokens, reasoningTokens }
}

export const extractUsageFromJsonBody = (bodyText: string): ParsedInferenceUsage | null => {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>
    return parseUsageObject(parsed["usage"], parsed)
  } catch {
    return null
  }
}

export const isTerminalSseDataPayload = (payload: string): boolean => {
  if (payload === "[DONE]") return true
  if (!payload.startsWith("{")) return false
  if (!payload.includes("finish_reason") && !payload.includes('"error"')) return false
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>
    if (typeof parsed["error"] === "object" && parsed["error"] !== null) return true
    const choices = parsed["choices"]
    if (Array.isArray(choices)) {
      for (const choice of choices) {
        if (typeof choice === "object" && choice !== null) {
          const reason = (choice as Record<string, unknown>)["finish_reason"]
          if (typeof reason === "string" && reason.trim().length > 0) return true
        }
      }
    }
  } catch {
    return false
  }
  return false
}

export const isFlushableTrailingSseLine = (rawLine: string): boolean => {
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

export const hasSseTokenDelta = (payload: string): boolean => {
  if (!payload.startsWith("{")) return false
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>
    const choices = parsed["choices"]
    if (!Array.isArray(choices) || choices.length === 0) return false
    const first = choices[0]
    if (typeof first !== "object" || first === null || Array.isArray(first)) return false
    const firstRec = first as Record<string, unknown>
    if (typeof firstRec["text"] === "string" && firstRec["text"].length > 0) return true
    const delta = firstRec["delta"]
    if (typeof delta !== "object" || delta === null || Array.isArray(delta)) return false
    const d = delta as Record<string, unknown>
    if (typeof d["content"] === "string" && d["content"].length > 0) return true
    if (typeof d["reasoning_content"] === "string" && d["reasoning_content"].length > 0) return true
    if (typeof d["reasoning"] === "string" && d["reasoning"].length > 0) return true
    if (Array.isArray(d["tool_calls"]) && d["tool_calls"].length > 0) return true
    return false
  } catch {
    return false
  }
}
