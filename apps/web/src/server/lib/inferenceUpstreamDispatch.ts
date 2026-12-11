/**
 * Upstream Dispatch, Vertex OAuth2 Token Minting & SSE Frame Parsers for `inferenceRoutes.ts`.
 *
 * Extracted from `apps/web/src/server/routes/inferenceRoutes.ts` to keep the route module
 * crisp and well below the monolith ceiling while uniting Psionic Fleet (`IE-13`) and
 * Vertex AI upstream execution.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import type {
  InflightTurnLease,
  OaFleetRouter,
  SelectedFleetCandidate
} from "./oaFleetRouter.ts"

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

const cancelResponseBodySafely = async (res: Response): Promise<boolean> => {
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

export interface PsionicFleetFetchSuccess {
  readonly ok: true
  readonly response: Response
  readonly candidate: SelectedFleetCandidate
  readonly lease: InflightTurnLease
}

export type PsionicFleetFetchResult =
  | PsionicFleetFetchSuccess
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }

export const performPsionicFleetFetch = async (input: {
  readonly fleetRouter: OaFleetRouter
  readonly candidates: ReadonlyArray<SelectedFleetCandidate>
  readonly estimatedPromptTokens: number
  readonly bodyText: string
  readonly fetchImpl: typeof fetch
  readonly signal: AbortSignal
  readonly cacheSalt: string
}): Promise<PsionicFleetFetchResult> => {
  let lastErrorResp: {
    readonly response: Response
    readonly candidate: SelectedFleetCandidate
    readonly lease: InflightTurnLease
  } | null = null

  for (let i = 0; i < input.candidates.length; i++) {
    const candidate = input.candidates[i]!
    const hasNext = i + 1 < input.candidates.length
    const lease = input.fleetRouter.beginInflightTurn(
      candidate.backend.id,
      input.estimatedPromptTokens
    )

    try {
      const headers: Record<string, string> = {
        "content-type": "application/json"
      }
      if (candidate.backend.token.length > 0) {
        headers["authorization"] = `Bearer ${candidate.backend.token}`
      }
      if (input.cacheSalt.length > 0) {
        headers["x-psionic-cache-salt"] = input.cacheSalt
      }

      const res = await input.fetchImpl(candidate.backend.chatCompletionsUrl, {
        method: "POST",
        headers,
        body: input.bodyText,
        signal: input.signal
      })

      if (hasNext && shouldFallbackToNextEndpoint(res.status)) {
        await cancelResponseBodySafely(res)
        lease.release({ ok: false, status: res.status })
        lastErrorResp = { response: res, candidate, lease }
        continue
      }

      return { ok: true, response: res, candidate, lease }
    } catch (err) {
      lease.release({ ok: false, status: 0 })
      if (input.signal.aborted) {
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
              ? `Confidential Cloud Psionic Qwen 4 Abliterated was not reached: ${err.message}`
              : "Confidential Cloud Psionic Qwen 4 Abliterated was not reached"
        }
      }
    }
  }

  if (lastErrorResp) {
    return {
      ok: true,
      response: lastErrorResp.response,
      candidate: lastErrorResp.candidate,
      lease: lastErrorResp.lease
    }
  }
  return {
    ok: false,
    status: 502,
    code: "upstream_unreachable",
    error: "Psionic fleet upstream was not reached"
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
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json"
        },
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

  if (lastResponse) {
    return { ok: true, response: lastResponse, backendId: lastBackendId }
  }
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

export const extractUsageFromJsonBody = (bodyText: string): ParsedInferenceUsage | null => {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>
    return parseUsageObject(parsed["usage"])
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
    const delta = (first as Record<string, unknown>)["delta"]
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
