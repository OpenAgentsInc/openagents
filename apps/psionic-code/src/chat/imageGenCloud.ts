/**
 * OpenAgents Cloud Image Generation RPC Client (`POST /api/v1/images/generations` — `#14911`).
 *
 * Split out from `src/tools/imageGenTool.ts` behind `#capabilities/cloud` (`cloud.live.ts`)
 * so v0.2 `local-psionic` builds physically contain 0 bytes of OpenAgents Cloud auth or
 * `/api/v1/images/generations` URL strings (verified by `scripts/verify-local-bundle.ts`).
 *
 * Architecture invariant (`AGENTS.md`, 2026-12-18):
 * - 100% of Google/Imagen/Gemini image-generation calls route strictly through the OpenAgents
 *   gateway (`https://openagents.com/api/v1/images/generations` or `OPENAGENTS_BASE_URL` for
 *   staging/local gateway testing). Direct calls to `generativelanguage.googleapis.com` or
 *   `aiplatform.googleapis.com` are refused fail-closed.
 */
import crypto from "node:crypto"
import {
  DEFAULT_OPENAGENTS_ORIGIN,
  loadValidOpenAgentsAuth,
  type OpenAgentsStoredAuth
} from "../auth/openagentsAuth.ts"
import type {
  CloudGenerateImageInput,
  CloudGenerateImageResult
} from "../capabilities/cloud.types.ts"

const DEFAULT_IMAGE_GEN_TIMEOUT_MS = 95_000

const formatUsdMicrosExact = (micros: number): string => {
  const safe = Number.isFinite(micros) && micros > 0 ? Math.trunc(micros) : 0
  if (safe === 0) return "$0.00"
  const dollars = safe / 1_000_000
  if (safe % 10_000 === 0) {
    return `$${dollars.toFixed(2)}`
  }
  return `$${dollars.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`
}

const formatUsdBalance = (micros: number): string => {
  const safe = Number.isFinite(micros) && micros > 0 ? Math.trunc(micros) : 0
  if (safe > 0 && safe < 10_000) return "<$0.01"
  return `$${(safe / 1_000_000).toFixed(2)}`
}

export const resolveOpenAgentsGatewayV1Url = (
  cloudAuth: OpenAgentsStoredAuth | undefined,
  env: Readonly<Record<string, string | undefined>> = process.env
):
  | { readonly ok: true; readonly baseUrl: string }
  | { readonly ok: false; readonly error: string } => {
  const rawOverride =
    env["OPENAGENTS_BASE_URL"]?.trim() ||
    env["OA_CONTROL_PLANE_ORIGIN"]?.trim() ||
    env["OA_API_ORIGIN"]?.trim()
  const baseCandidate = rawOverride || `${cloudAuth?.origin ?? DEFAULT_OPENAGENTS_ORIGIN}/api/v1`
  const stripped = baseCandidate.replace(/\/+$/, "")

  let parsedUrl: URL
  try {
    parsedUrl = new URL(stripped)
  } catch {
    return { ok: false, error: `Invalid OpenAgents gateway URL: ${baseCandidate}` }
  }

  const hostLower = parsedUrl.hostname.toLowerCase()
  if (
    hostLower === "generativelanguage.googleapis.com" ||
    hostLower.endsWith(".googleapis.com") ||
    hostLower.includes("aiplatform.googleapis.com")
  ) {
    return {
      ok: false,
      error:
        "Direct Google / Vertex AI URLs are prohibited; image generation must route strictly through the OpenAgents /api/v1 gateway."
    }
  }

  if (stripped.endsWith("/api/v1") || stripped.endsWith("/v1")) {
    return { ok: true, baseUrl: stripped }
  }
  return { ok: true, baseUrl: `${stripped}/api/v1` }
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v)

export async function invokeCloudGenerateImage(
  input: CloudGenerateImageInput
): Promise<CloudGenerateImageResult> {
  const env = input.env ?? process.env
  const fetchFn = input.fetchImpl ?? fetch

  let activeAuth: OpenAgentsStoredAuth | undefined = input.cloudAuth
  if (!activeAuth) {
    activeAuth = await loadValidOpenAgentsAuth({
      env,
      ...(input.homeDir ? { homeDir: input.homeDir } : {}),
      fetchImpl: fetchFn
    }).catch(() => undefined)
  }

  const envBearer = env["OPENAGENTS_TOKEN"]?.trim() || env["OPENAGENTS_API_KEY"]?.trim()
  const accessToken = activeAuth?.accessToken?.trim() || envBearer || ""
  if (accessToken.length === 0) {
    return {
      ok: false,
      status: 401,
      code: "unauthenticated",
      error:
        "Not logged in to OpenAgents Cloud. Run `psionic-code login` (or `/login`) to authenticate before using `generate_image`."
    }
  }

  const resolvedUrl = resolveOpenAgentsGatewayV1Url(activeAuth, env)
  if (!resolvedUrl.ok) {
    return {
      ok: false,
      status: 400,
      code: "invalid_gateway_url",
      error: resolvedUrl.error
    }
  }

  const endpointUrl = `${resolvedUrl.baseUrl}/images/generations`
  const idempotencyKey = `psicode-img-${crypto.randomUUID()}`
  const requestBody = JSON.stringify({
    prompt: input.prompt,
    ...(input.model ? { model: input.model } : {}),
    n: input.count ?? 1,
    ...(input.aspectRatio ? { aspect_ratio: input.aspectRatio } : {}),
    ...(input.size ? { image_size: input.size } : {}),
    response_format: "b64_json",
    output_mime_type: "image/png",
    ...(input.referenceImages && input.referenceImages.length > 0
      ? {
          reference_images: input.referenceImages.map((r) => ({
            data: r.data,
            mime_type: r.mimeType
          }))
        }
      : {})
  })

  const timeoutSignal = AbortSignal.timeout(input.timeoutMs ?? DEFAULT_IMAGE_GEN_TIMEOUT_MS)
  const effectiveSignal = input.signal
    ? AbortSignal.any([input.signal, timeoutSignal])
    : timeoutSignal

  const dispatchOnce = async (token: string): Promise<Response> =>
    fetchFn(endpointUrl, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${token}`,
        "idempotency-key": idempotencyKey
      },
      body: requestBody,
      signal: effectiveSignal
    })

  let res: Response
  try {
    res = await dispatchOnce(accessToken)
    if (res.status === 401 && activeAuth?.authKind === "workos" && activeAuth.refreshToken) {
      const refreshed = await loadValidOpenAgentsAuth({
        env,
        ...(input.homeDir ? { homeDir: input.homeDir } : {}),
        fetchImpl: fetchFn,
        forceRefresh: true
      }).catch(() => undefined)
      if (refreshed?.accessToken && refreshed.accessToken !== accessToken) {
        res = await dispatchOnce(refreshed.accessToken)
      }
    }
  } catch (err) {
    const timedOut = timeoutSignal.aborted && !(input.signal?.aborted ?? false)
    if (input.signal?.aborted) {
      return {
        ok: false,
        status: 499,
        code: "cancelled",
        error: "Image generation cancelled."
      }
    }
    return {
      ok: false,
      status: timedOut ? 504 : 502,
      code: timedOut ? "timeout" : "network_error",
      error: timedOut
        ? "Timed out waiting for OpenAgents image generation gateway."
        : `Failed to reach OpenAgents image generation gateway: ${err instanceof Error ? err.message : String(err)}`
    }
  }

  const rawText = await res.text().catch(() => "")
  let parsed: Record<string, unknown> = {}
  try {
    const json: unknown = JSON.parse(rawText)
    if (isRecord(json)) parsed = json
  } catch {
    // handle non-JSON error bodies below
  }

  if (!res.ok) {
    const errObj = isRecord(parsed["error"]) ? parsed["error"] : null
    const code =
      (errObj && typeof errObj["code"] === "string" && errObj["code"]) ||
      (typeof parsed["code"] === "string" && parsed["code"]) ||
      (res.status === 402
        ? "insufficient_credits"
        : res.status === 401
          ? "unauthorized"
          : res.status === 429
            ? "rate_limited"
            : "gateway_error")

    if (res.status === 401) {
      return {
        ok: false,
        status: 401,
        code,
        error:
          "OpenAgents Cloud session expired or unauthorized. Run `psionic-code login` (or `/login`) and retry."
      }
    }

    if (res.status === 402 || code === "insufficient_credits") {
      const reqMicrosRaw =
        errObj?.["required_micros"] ??
        errObj?.["required_usd_micros"] ??
        parsed["required_micros"] ??
        parsed["required_usd_micros"]
      const balMicrosRaw =
        errObj?.["balance_micros"] ??
        errObj?.["balance_usd_micros"] ??
        parsed["balance_micros"] ??
        parsed["balance_usd_micros"]
      const reqMicros =
        typeof reqMicrosRaw === "number" && Number.isFinite(reqMicrosRaw)
          ? Math.max(0, Math.trunc(reqMicrosRaw))
          : undefined
      const balMicros =
        typeof balMicrosRaw === "number" && Number.isFinite(balMicrosRaw)
          ? Math.max(0, Math.trunc(balMicrosRaw))
          : undefined
      const costDetail =
        reqMicros !== undefined && balMicros !== undefined
          ? `Required: ${formatUsdMicrosExact(reqMicros)} USD · Current balance: ${formatUsdBalance(balMicros)} USD.`
          : "Insufficient USD cloud credits."
      return {
        ok: false,
        status: 402,
        code: "insufficient_credits",
        ...(reqMicros !== undefined ? { requiredUsdMicros: reqMicros } : {}),
        ...(balMicros !== undefined ? { balanceUsdMicros: balMicros } : {}),
        error: `Insufficient OpenAgents Cloud credits for image generation. ${costDetail} Top up credits at https://openagents.com/settings/credits.`
      }
    }

    const upstreamMsg =
      (errObj && typeof errObj["message"] === "string" && errObj["message"].trim()) ||
      (typeof parsed["message"] === "string" && parsed["message"].trim()) ||
      rawText.trim().slice(0, 300) ||
      `HTTP ${res.status}`

    return {
      ok: false,
      status: res.status,
      code,
      error: `Image generation failed (${code}, HTTP ${res.status}): ${upstreamMsg}`
    }
  }

  const rawData = Array.isArray(parsed["data"]) ? parsed["data"] : []
  const images: Array<{
    readonly b64Json: string
    readonly mimeType: "image/png" | "image/jpeg" | "image/webp"
    readonly revisedPrompt?: string | undefined
  }> = []

  for (const item of rawData) {
    if (!isRecord(item)) continue
    const b64 = typeof item["b64_json"] === "string" ? item["b64_json"].trim() : ""
    if (b64.length === 0) continue
    const rawMime = typeof item["mime_type"] === "string" ? item["mime_type"].trim() : "image/png"
    const mimeType: "image/png" | "image/jpeg" | "image/webp" =
      rawMime === "image/jpeg" || rawMime === "image/webp" ? rawMime : "image/png"
    const revisedPrompt =
      typeof item["revised_prompt"] === "string" && item["revised_prompt"].trim().length > 0
        ? item["revised_prompt"].trim()
        : undefined
    images.push({
      b64Json: b64,
      mimeType,
      ...(revisedPrompt !== undefined ? { revisedPrompt } : {})
    })
  }

  if (images.length === 0) {
    return {
      ok: false,
      status: 502,
      code: "empty_images",
      error: "Gateway completed without returning any image data."
    }
  }

  const usage = isRecord(parsed["usage"]) ? parsed["usage"] : null
  const billing = isRecord(parsed["billing"]) ? parsed["billing"] : null
  const headerCost = Number(
    res.headers.get("x-openagents-cost-micros") ?? res.headers.get("x-oa-cost-usd-micros") ?? "NaN"
  )
  const headerBal = Number(
    res.headers.get("x-openagents-balance-micros") ??
      res.headers.get("x-oa-balance-usd-micros") ??
      "NaN"
  )

  const costMicrosRaw =
    usage?.["cost_micros"] ??
    usage?.["cost_usd_micros"] ??
    billing?.["cost_micros"] ??
    billing?.["cost_usd_micros"] ??
    (Number.isFinite(headerCost) ? headerCost : 0)
  const costUsdMicros =
    typeof costMicrosRaw === "number" && Number.isFinite(costMicrosRaw)
      ? Math.max(0, Math.trunc(costMicrosRaw))
      : 0

  const balMicrosRaw =
    usage?.["balance_micros"] ??
    usage?.["balance_usd_micros"] ??
    billing?.["balance_micros"] ??
    billing?.["balance_usd_micros"] ??
    (Number.isFinite(headerBal) ? headerBal : undefined)
  const balanceUsdMicros =
    typeof balMicrosRaw === "number" && Number.isFinite(balMicrosRaw)
      ? Math.max(0, Math.trunc(balMicrosRaw))
      : undefined

  const modelUsed =
    typeof parsed["model"] === "string" && parsed["model"].trim().length > 0
      ? parsed["model"].trim()
      : (input.model ?? "google/imagen-4.0-generate-001")
  const requestId =
    (typeof parsed["request_id"] === "string" && parsed["request_id"].trim()) ||
    res.headers.get("x-openagents-request-id") ||
    undefined

  return {
    ok: true,
    model: modelUsed,
    images,
    costUsdMicros,
    costUsd: formatUsdMicrosExact(costUsdMicros),
    ...(balanceUsdMicros !== undefined
      ? {
          balanceUsdMicros,
          balanceUsd: formatUsdBalance(balanceUsdMicros)
        }
      : {}),
    ...(requestId ? { requestId } : {})
  }
}
