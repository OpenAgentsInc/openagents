import { Data, Option, Schema } from "effect"
/**
 * Zero-Secret Loopback Provider Proxy & Single-Session Access-Token Broker (#28).
 *
 * Strictly zero external dependencies (Node built-ins + zero-dep `src/shared/*`)
 * so it runs natively inside `Dockerfile.sandbox` under `node --experimental-strip-types`
 * AND in local `OaWorkerProcess` / Vitest hermetic security tests.
 *
 * Security invariants:
 *   1. Loopback-only (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`); non-loopback → HTTP 403.
 *   2. Dedicated per-session secrets verified with `timingSafeEqual`:
 *      - `providerProxySecret` (`oa_lbp_<48hex>`) gates `/local/providers/{anthropic,openai,google}/*`.
 *      - `providerTokenSecret` (`oa_ptk_<48hex>`) gates `POST /local/provider-token`
 *        (strictly rejects `desktopSecret` and `providerProxySecret`).
 *   3. Decrypted credentials exist strictly in bridge RAM (short TTL cache, immediately
 *      evicted on exit/reap/shutdown/switch) and NEVER touch disk or child `process.env`.
 *   4. Custom `baseUrl` values are unconditionally validated with `validateProviderBaseUrl`
 *      and called with `{ redirect: "error" }`.
 *   5. All upstream error bodies and logs are scrubbed via `redactProviderSecrets`.
 */
import { randomBytes, timingSafeEqual } from "node:crypto"
import type http from "node:http"
import {
  classifyProviderUsageLimit,
  stripProviderModelPrefix,
  type ProviderHarness,
  type ProviderUsageLimit
} from "@openagentsinc/shared/provider-adapter-core.ts"
import {
  buildSanitizedChildEnv,
  redactProviderSecrets,
  SENSITIVE_PROVIDER_ENV_KEYS,
  stripSensitiveProviderEnv,
  validateAwsRegion,
  validateGcpLocation,
  validateGcpProject,
  validateProviderBaseUrl,
  validateUpstreamModelId
} from "@openagentsinc/shared/provider-security.ts"

export { buildSanitizedChildEnv, SENSITIVE_PROVIDER_ENV_KEYS, stripSensitiveProviderEnv }

export type ProxyProviderName = "anthropic" | "openai" | "google"
export type SandboxProviderKind = ProxyProviderName | "openagents"

export type SandboxExecutionCredential =
  | { readonly kind: "managed_credits" }
  | {
      readonly kind: "api_key"
      readonly apiKey: string
      readonly baseUrl?: string | undefined
      readonly organizationId?: string | undefined
    }
  | {
      readonly kind: "setup_token"
      readonly accessToken: string
      readonly baseUrl?: string | undefined
    }
  | {
      readonly kind: "oauth_subscription"
      readonly accessToken: string
      readonly tokenType: string
      readonly expiresAtMs?: number | undefined
      readonly issuer: string
      readonly resource?: string | undefined
      readonly baseUrl?: string | undefined
    }
  | {
      readonly kind: "bedrock"
      readonly awsRegion: string
      readonly bedrockApiKey?: string | undefined
      readonly awsAccessKeyId?: string | undefined
      readonly awsSecretAccessKey?: string | undefined
      readonly awsSessionToken?: string | undefined
      readonly baseUrl?: string | undefined
    }
  | {
      readonly kind: "vertex_adc"
      readonly gcpProject: string
      readonly gcpLocation: string
      readonly accessToken?: string | undefined
      readonly baseUrl?: string | undefined
    }

export interface SandboxProviderExecution {
  readonly providerAccountId: string
  readonly provider: SandboxProviderKind
  readonly harness: ProviderHarness
  readonly authKind:
    | "oauth_subscription"
    | "api_key"
    | "setup_token"
    | "vertex_adc"
    | "local_cli_discovered"
    | "managed_credits"
  readonly backend?: "first_party" | "bedrock" | "vertex" | undefined
  readonly tokenBrokerUrl?: string | undefined
  readonly statusCallbackUrl?: string | undefined
  readonly credentials: SandboxExecutionCredential
}

export interface ProviderProxySessionBinding {
  readonly sessionId: string
  readonly accountId: string
  readonly providerAccountId: string
  readonly provider: SandboxProviderKind
  readonly providerProxySecret: string
  readonly providerTokenSecret: string
  readonly desktopSecret?: string | undefined
  readonly tokenBrokerUrl?: string | undefined
  readonly statusCallbackUrl?: string | undefined
  readonly initialCredential?: SandboxExecutionCredential | undefined
}

export interface ResolvedCredentialEntry {
  readonly provider: SandboxProviderKind
  readonly credential: SandboxExecutionCredential
  readonly expiresAtMs?: number | undefined
}

export interface LoopbackProviderProxyOptions {
  /**
   * Optional callback fetching fresh short-lived execution credentials from the
   * control plane (`POST /api/internal/sandbox/provider-token`) when the cache
   * misses or `forceRefresh` is requested.
   */
  readonly resolveCredential?: (req: {
    readonly sessionId: string
    readonly accountId: string
    readonly providerAccountId: string
    readonly provider: SandboxProviderKind
    readonly tokenBrokerUrl?: string | undefined
    readonly forceRefresh: boolean
  }) => Promise<ResolvedCredentialEntry>
  /**
   * Optional callback invoked whenever an upstream provider returns a 429/529/
   * `RESOURCE_EXHAUSTED` usage limit (e.g. to notify `/api/internal/sandbox/provider-status`).
   */
  readonly onUsageLimit?: (
    session: ProviderProxySessionBinding,
    limit: ProviderUsageLimit
  ) => void | Promise<void>
  /**
   * Optional callback invoked when a previously rate-limited session receives a
   * successful `2xx` provider response.
   */
  readonly onProviderSuccess?: (session: ProviderProxySessionBinding) => void | Promise<void>
  /**
   * Optional custom `fetch` implementation (used by tests or custom runtimes).
   */
  readonly fetchImpl?: typeof fetch | undefined
  /**
   * Optional default upstream origins for hermetic tests where no user-supplied
   * custom `baseUrl` is configured. Note: ANY user-supplied credential `baseUrl`
   * is ALWAYS unconditionally validated via `validateProviderBaseUrl`!
   */
  readonly defaultUpstreamOrigins?: {
    readonly anthropic?: string | undefined
    readonly openai?: string | undefined
    readonly google?: string | undefined
  }
  readonly upstreamTimeoutMs?: number | undefined
  readonly now?: (() => number) | undefined
}

export interface LoopbackProviderProxy {
  readonly registerSession: (binding: ProviderProxySessionBinding) => void
  readonly evictSession: (sessionId: string) => void
  readonly clearAll: () => void
  readonly getSessionCount: () => number
  readonly getCachedCredentialCount: () => number
  /**
   * Handles `/local/providers/{anthropic,openai,google}/*` and `POST /local/provider-token`.
   * Returns `true` if the request path matched and was handled, `false` otherwise.
   */
  readonly handleRequest: (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL
  ) => Promise<boolean>
}

export const MAX_PROVIDER_PROXY_BODY_BYTES = 16 * 1024 * 1024 // 16 MiB
export const MAX_TOKEN_BROKER_BODY_BYTES = 4096 // 4 KiB
export const MAX_TOKEN_BROKER_JOBS = 16
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 30_000
const CREDENTIAL_CACHE_MAX_TTL_MS = 5 * 60_000
const CREDENTIAL_REFRESH_LEAD_MS = 60_000

const DEFAULT_ANTHROPIC_ORIGIN = "https://api.anthropic.com"
const DEFAULT_OPENAI_ORIGIN = "https://api.openai.com"
const DEFAULT_GOOGLE_ORIGIN = "https://generativelanguage.googleapis.com"

const STRIPPED_UPSTREAM_REQUEST_HEADERS = new Set([
  "authorization",
  "x-api-key",
  "x-goog-api-key",
  "x-oa-session-secret",
  "x-oa-provider-token-secret",
  "cookie",
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "content-length"
])

export const generateProviderProxySecret = (): string =>
  `oa_lbp_${randomBytes(24).toString("hex")}`

export const generateProviderTokenSecret = (): string =>
  `oa_ptk_${randomBytes(24).toString("hex")}`

export const isLoopbackAddress = (addr: string | undefined): boolean =>
  addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1"

const safeEqualSecret = (a: string, b: string): boolean => {
  if (a.length === 0 || b.length === 0) return false
  const bufA = Buffer.from(a, "utf8")
  const bufB = Buffer.from(b, "utf8")
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

const sendProxyJson = (
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extraHeaders?: Readonly<Record<string, string>>
) => {
  if (res.headersSent || res.writableEnded) {
    if (!res.writableEnded && !res.destroyed) {
      res.end()
    }
    return
  }
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "content-length": String(Buffer.byteLength(payload)),
    ...(extraHeaders ?? {})
  })
  res.end(payload)
}

class BodyTooLargeError extends Data.TaggedError("BodyTooLargeError")<{ readonly message: string; readonly limitBytes: number }> {
  constructor(limitBytes: number) { super({ limitBytes, message: `Request body exceeded ${limitBytes} bytes limit` }) }
}

const readBoundedBody = (req: http.IncomingMessage, maxBytes: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Array<Buffer> = []
    let total = 0
    let settled = false

    const fail = (err: Error) => {
      if (settled) return
      settled = true
      reject(err)
    }

    req.on("data", (chunk: Buffer | string) => {
      if (settled) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8")
      total += buf.length
      if (total > maxBytes) {
        req.pause()
        fail(new BodyTooLargeError(maxBytes))
        return
      }
      chunks.push(buf)
    })
    req.on("end", () => {
      if (settled) return
      settled = true
      resolve(Buffer.concat(chunks))
    })
    req.on("error", (err) => fail(err))
  })

const extractHeaderString = (
  req: http.IncomingMessage,
  name: string
): string => {
  const val = req.headers[name.toLowerCase()]
  if (typeof val === "string") return val.trim()
  if (Array.isArray(val) && val.length > 0 && typeof val[0] === "string") {
    return val[0].trim()
  }
  return ""
}

const extractProxySecretFromRequest = (req: http.IncomingMessage): string => {
  const explicit = extractHeaderString(req, "x-oa-session-secret")
  if (explicit.length > 0) return explicit
  const auth = extractHeaderString(req, "authorization")
  if (auth.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim()
    if (token.length > 0) return token
  }
  const xApiKey = extractHeaderString(req, "x-api-key")
  if (xApiKey.length > 0) return xApiKey
  const xGoogApiKey = extractHeaderString(req, "x-goog-api-key")
  if (xGoogApiKey.length > 0) return xGoogApiKey
  return ""
}

const extractTokenSecretFromRequest = (req: http.IncomingMessage): string => {
  const dedicated = extractHeaderString(req, "x-oa-provider-token-secret")
  if (dedicated.length > 0) return dedicated
  const sessionHeader = extractHeaderString(req, "x-oa-session-secret")
  if (sessionHeader.length > 0) return sessionHeader
  const auth = extractHeaderString(req, "authorization")
  if (auth.toLowerCase().startsWith("bearer ")) {
    const token = auth.slice(7).trim()
    if (token.length > 0) return token
  }
  return ""
}

// ---- Phase A OpenAI-Compatible Request & SSE Translators ----

const UnknownJsonSchema = Schema.fromJsonString(Schema.Unknown)
const decodeJsonUnknownOption = Schema.decodeUnknownOption(UnknownJsonSchema)

const asRec = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null

const safeJsonParseObject = (raw: unknown): Record<string, unknown> => {
  if (typeof raw === "object" && raw !== null && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    const decoded = decodeJsonUnknownOption(raw)
    if (Option.isSome(decoded)) return asRec(decoded.value) ?? {}
  }
  return {}
}

const parseDataUrl = (
  url: string
): { readonly mediaType: string; readonly data: string } | null => {
  const match = /^data:([a-zA-Z0-9.+_-]+\/[a-zA-Z0-9.+_-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(
    url.trim()
  )
  if (!match) return null
  return {
    mediaType: match[1]!,
    data: match[2]!.replace(/\s+/g, "")
  }
}

const extractMessageText = (content: unknown): string => {
  if (typeof content === "string") return content
  if (Array.isArray(content)) {
    const parts: Array<string> = []
    for (const part of content) {
      const rec = asRec(part)
      if (!rec) continue
      if (rec["type"] === "text" && typeof rec["text"] === "string") {
        parts.push(rec["text"])
      }
    }
    return parts.join("\n")
  }
  return ""
}

/**
 * Normalizes an OpenAI `/chat/completions` request payload from `oa-worker` before
 * forwarding to OpenAI:
 * - Strips `openai/` | `anthropic/` | `google/` prefix.
 * - Moves `max_tokens` → `max_completion_tokens` (and drops `temperature`) for
 *   reasoning/GPT-5/GPT-6 models (`o1*`, `o3*`, `o4*`, `gpt-5*`, `gpt-6*`).
 * - Drops `reasoning_effort` for non-reasoning `gpt-4*` models.
 */
export const normalizeOpenAiChatRequest = (
  body: Record<string, unknown>
): Record<string, unknown> => {
  const out: Record<string, unknown> = { ...body }
  const rawModel = typeof body["model"] === "string" ? body["model"] : ""
  const cleanModel = stripProviderModelPrefix(rawModel)
  if (cleanModel.length > 0) {
    out["model"] = cleanModel
  }

  const isReasoningModel = /^(?:o[134]|gpt-5|gpt-6)/i.test(cleanModel)
  const isLegacyGpt4 = /^gpt-4/i.test(cleanModel)

  if (isReasoningModel) {
    if (out["max_completion_tokens"] === undefined && typeof out["max_tokens"] === "number") {
      out["max_completion_tokens"] = out["max_tokens"]
    }
    delete out["max_tokens"]
    delete out["temperature"]
  } else if (isLegacyGpt4) {
    delete out["reasoning_effort"]
  }

  return out
}

const mapReasoningEffortToAnthropicBudget = (effort: unknown): number | undefined => {
  if (typeof effort !== "string") return undefined
  switch (effort.trim().toLowerCase()) {
    case "low":
      return 4096
    case "medium":
      return 10240
    case "high":
    case "xhigh":
    case "max":
      return 24576
    default:
      return undefined
  }
}

/**
 * Translates an OpenAI `/chat/completions` request (emitted by `oa-worker` under
 * `OA_AGENT_BACKEND=openrouter`) into an Anthropic `/v1/messages` request payload.
 */
export const openaiToAnthropicRequest = (
  body: Record<string, unknown>
): Record<string, unknown> => {
  const rawModel = typeof body["model"] === "string" ? body["model"] : ""
  const cleanModel = stripProviderModelPrefix(rawModel) || "claude-sonnet-4-6"
  const rawMessages = Array.isArray(body["messages"]) ? body["messages"] : []

  const systemParts: Array<string> = []
  const converted: Array<{ readonly role: "user" | "assistant"; readonly content: Array<Record<string, unknown>> }> = []

  const pushMessage = (role: "user" | "assistant", blocks: Array<Record<string, unknown>>) => {
    if (blocks.length === 0) return
    const prev = converted[converted.length - 1]
    if (prev && prev.role === role) {
      prev.content.push(...blocks)
    } else {
      converted.push({ role, content: [...blocks] })
    }
  }

  for (const item of rawMessages) {
    const msg = asRec(item)
    if (!msg) continue
    const role = typeof msg["role"] === "string" ? msg["role"] : ""

    if (role === "system" || role === "developer") {
      const sysText = extractMessageText(msg["content"]).trim()
      if (sysText.length > 0) systemParts.push(sysText)
      continue
    }

    if (role === "tool") {
      const toolUseId = typeof msg["tool_call_id"] === "string" ? msg["tool_call_id"] : "tool_call"
      const toolText = extractMessageText(msg["content"])
      pushMessage("user", [
        {
          type: "tool_result",
          tool_use_id: toolUseId,
          content: toolText
        }
      ])
      continue
    }

    if (role === "assistant") {
      const blocks: Array<Record<string, unknown>> = []
      const text = extractMessageText(msg["content"])
      if (text.length > 0) {
        blocks.push({ type: "text", text })
      }
      if (Array.isArray(msg["tool_calls"])) {
        for (const rawTc of msg["tool_calls"]) {
          const tc = asRec(rawTc)
          const fn = asRec(tc?.["function"])
          if (!tc || !fn) continue
          const name = typeof fn["name"] === "string" ? fn["name"] : ""
          if (!name) continue
          blocks.push({
            type: "tool_use",
            id: typeof tc["id"] === "string" && tc["id"].length > 0 ? tc["id"] : `toolu_${blocks.length}`,
            name,
            input: safeJsonParseObject(fn["arguments"])
          })
        }
      }
      pushMessage("assistant", blocks)
      continue
    }

    // User message (string or multimodal array with `image_url`)
    const blocks: Array<Record<string, unknown>> = []
    const content = msg["content"]
    if (typeof content === "string") {
      if (content.length > 0) blocks.push({ type: "text", text: content })
    } else if (Array.isArray(content)) {
      for (const part of content) {
        const p = asRec(part)
        if (!p) continue
        if (p["type"] === "text" && typeof p["text"] === "string" && p["text"].length > 0) {
          blocks.push({ type: "text", text: p["text"] })
        } else if (p["type"] === "image_url") {
          const imgObj = asRec(p["image_url"])
          const imgUrl = typeof imgObj?.["url"] === "string" ? imgObj["url"] : ""
          const dataUrl = parseDataUrl(imgUrl)
          if (dataUrl) {
            blocks.push({
              type: "image",
              source: {
                type: "base64",
                media_type: dataUrl.mediaType,
                data: dataUrl.data
              }
            })
          }
        }
      }
    }
    pushMessage("user", blocks)
  }

  const tools: Array<Record<string, unknown>> = []
  if (Array.isArray(body["tools"])) {
    for (const rawTool of body["tools"]) {
      const t = asRec(rawTool)
      const fn = asRec(t?.["function"])
      if (!fn || typeof fn["name"] !== "string" || fn["name"].trim().length === 0) continue
      tools.push({
        name: fn["name"],
        ...(typeof fn["description"] === "string" ? { description: fn["description"] } : {}),
        input_schema:
          typeof fn["parameters"] === "object" && fn["parameters"] !== null
            ? fn["parameters"]
            : { type: "object", properties: {} }
      })
    }
    tools.sort((a, b) => String(a["name"] ?? "").localeCompare(String(b["name"] ?? "")))
  }

  // Anthropic prompt caching: place ephemeral cache breakpoints on static system prompt,
  // final tool definition, and the penultimate conversation message's last cacheable block
  // (<= 3 breakpoints total, safely under Anthropic's 4-breakpoint limit).
  const EPHEMERAL_CACHE_CONTROL = { type: "ephemeral" } as const
  if (tools.length > 0) {
    tools[tools.length - 1] = {
      ...tools[tools.length - 1]!,
      cache_control: EPHEMERAL_CACHE_CONTROL
    }
  }
  if (converted.length >= 2) {
    const prevMsg = converted[converted.length - 2]!
    for (let bi = prevMsg.content.length - 1; bi >= 0; bi -= 1) {
      const block = prevMsg.content[bi]!
      const bType = typeof block["type"] === "string" ? block["type"] : ""
      const isNonEmptyText =
        bType === "text" && typeof block["text"] === "string" && block["text"].length > 0
      const isCacheableBlock =
        isNonEmptyText || bType === "tool_result" || bType === "tool_use" || bType === "image"
      if (isCacheableBlock) {
        prevMsg.content[bi] = { ...block, cache_control: EPHEMERAL_CACHE_CONTROL }
        break
      }
    }
  }

  const budgetTokens = mapReasoningEffortToAnthropicBudget(body["reasoning_effort"])
  const requestedMax =
    typeof body["max_tokens"] === "number" && Number.isFinite(body["max_tokens"])
      ? Math.floor(body["max_tokens"])
      : typeof body["max_completion_tokens"] === "number" &&
          Number.isFinite(body["max_completion_tokens"])
        ? Math.floor(body["max_completion_tokens"])
        : 8192
  const cappedMax = Math.min(64_000, Math.max(1024, requestedMax))
  const effectiveMaxTokens =
    budgetTokens !== undefined ? Math.min(64_000, Math.max(cappedMax, budgetTokens + 4096)) : cappedMax

  const out: Record<string, unknown> = {
    model: cleanModel,
    max_tokens: effectiveMaxTokens,
    stream: body["stream"] !== false,
    messages: converted
  }
  if (systemParts.length > 0) {
    out["system"] = [
      {
        type: "text",
        text: systemParts.join("\n\n"),
        cache_control: EPHEMERAL_CACHE_CONTROL
      }
    ]
  }
  if (tools.length > 0) {
    out["tools"] = tools
  }
  if (budgetTokens !== undefined) {
    out["thinking"] = { type: "enabled", budget_tokens: budgetTokens }
  } else if (typeof body["temperature"] === "number" && Number.isFinite(body["temperature"])) {
    out["temperature"] = body["temperature"]
  }

  return out
}

const sseChunk = (payload: Record<string, unknown>): Uint8Array =>
  new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`)

const SSE_DONE_BYTES = new TextEncoder().encode("data: [DONE]\n\n")

const mapAnthropicStopReason = (stopReason: string): string =>
  stopReason === "tool_use"
    ? "tool_calls"
    : stopReason === "max_tokens"
      ? "length"
      : stopReason === "refusal"
        ? "refusal"
        : "stop"

/**
 * Translates a non-streaming Anthropic `/v1/messages` (or Bedrock `/invoke` /
 * Vertex `:rawPredict`) JSON response into an OpenAI `chat.completion` JSON object.
 */
export const anthropicJsonToOpenAiChatCompletion = (
  raw: Record<string, unknown>,
  fallbackModel: string
): Record<string, unknown> => {
  const id =
    typeof raw["id"] === "string" && raw["id"].trim().length > 0
      ? raw["id"].trim()
      : "chatcmpl-oa-anthropic"
  const model =
    typeof raw["model"] === "string" && raw["model"].trim().length > 0
      ? raw["model"].trim()
      : fallbackModel
  const blocks = Array.isArray(raw["content"]) ? raw["content"] : []
  const textParts: Array<string> = []
  const reasoningParts: Array<string> = []
  const toolCalls: Array<Record<string, unknown>> = []

  for (let i = 0; i < blocks.length; i += 1) {
    const block = asRec(blocks[i])
    if (!block) continue
    const bType = typeof block["type"] === "string" ? block["type"] : ""
    if (bType === "thinking" && typeof block["thinking"] === "string" && block["thinking"].length > 0) {
      reasoningParts.push(block["thinking"])
    } else if (bType === "text" && typeof block["text"] === "string" && block["text"].length > 0) {
      textParts.push(block["text"])
    } else if (bType === "tool_use") {
      const callId =
        typeof block["id"] === "string" && block["id"].length > 0
          ? block["id"]
          : `call_${toolCalls.length}`
      const name = typeof block["name"] === "string" && block["name"].length > 0 ? block["name"] : "tool"
      toolCalls.push({
        id: callId,
        type: "function",
        function: {
          name,
          arguments: JSON.stringify(block["input"] ?? {})
        }
      })
    }
  }

  const stopReason = typeof raw["stop_reason"] === "string" ? raw["stop_reason"] : ""
  const finishReason =
    stopReason.length > 0
      ? mapAnthropicStopReason(stopReason)
      : toolCalls.length > 0
        ? "tool_calls"
        : "stop"
  const usage = asRec(raw["usage"])
  const inputTokens = typeof usage?.["input_tokens"] === "number" ? usage["input_tokens"] : 0
  const outputTokens = typeof usage?.["output_tokens"] === "number" ? usage["output_tokens"] : 0
  const cacheReadTokens =
    typeof usage?.["cache_read_input_tokens"] === "number" ? usage["cache_read_input_tokens"] : 0
  const cacheWriteTokens =
    typeof usage?.["cache_creation_input_tokens"] === "number"
      ? usage["cache_creation_input_tokens"]
      : 0
  // OpenAI Chat Completions `prompt_tokens` is inclusive of cached & cache-write tokens,
  // whereas Anthropic's `input_tokens` excludes them.
  const totalPromptTokens = inputTokens + cacheReadTokens + cacheWriteTokens

  const message: Record<string, unknown> = {
    role: "assistant",
    content: textParts.length > 0 ? textParts.join("") : null
  }
  if (reasoningParts.length > 0) {
    message["reasoning_content"] = reasoningParts.join("")
  }
  if (toolCalls.length > 0) {
    message["tool_calls"] = toolCalls
  }

  return {
    id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [
      {
        index: 0,
        message,
        finish_reason: finishReason
      }
    ],
    usage: {
      prompt_tokens: totalPromptTokens,
      completion_tokens: outputTokens,
      total_tokens: totalPromptTokens + outputTokens,
      prompt_tokens_details: {
        cached_tokens: cacheReadTokens,
        ...(cacheWriteTokens > 0 ? { cache_write_tokens: cacheWriteTokens } : {})
      }
    }
  }
}

/**
 * Emits a single-field-per-chunk OpenAI SSE stream from a non-streaming Anthropic JSON
 * `Message` (used when upstream Bedrock `/model/:id/invoke` returns JSON for a streaming
 * OpenAI `/chat/completions` caller).
 */
export const anthropicJsonToOpenAiSseStream = (
  raw: Record<string, unknown>,
  fallbackModel: string
): ReadableStream<Uint8Array> => {
  const completion = anthropicJsonToOpenAiChatCompletion(raw, fallbackModel)
  const model = typeof completion["model"] === "string" ? completion["model"] : fallbackModel
  const choices = Array.isArray(completion["choices"]) ? completion["choices"] : []
  const firstChoice = asRec(choices[0])
  const msg = asRec(firstChoice?.["message"])
  const finishReason =
    typeof firstChoice?.["finish_reason"] === "string" ? firstChoice["finish_reason"] : "stop"
  const usage = asRec(completion["usage"])

  return new ReadableStream<Uint8Array>({
    start(controller) {
      if (typeof msg?.["reasoning_content"] === "string" && msg["reasoning_content"].length > 0) {
        controller.enqueue(
          sseChunk({
            choices: [{ index: 0, delta: { reasoning_content: msg["reasoning_content"] } }]
          })
        )
      }
      if (typeof msg?.["content"] === "string" && msg["content"].length > 0) {
        controller.enqueue(
          sseChunk({
            choices: [{ index: 0, delta: { content: msg["content"] } }]
          })
        )
      }
      const toolCalls = Array.isArray(msg?.["tool_calls"]) ? msg["tool_calls"] : []
      for (let idx = 0; idx < toolCalls.length; idx += 1) {
        const tc = asRec(toolCalls[idx])
        const fn = asRec(tc?.["function"])
        if (!tc || !fn) continue
        controller.enqueue(
          sseChunk({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: idx,
                      id: typeof tc["id"] === "string" ? tc["id"] : `call_${idx}`,
                      type: "function",
                      function: {
                        name: typeof fn["name"] === "string" ? fn["name"] : "tool",
                        arguments: typeof fn["arguments"] === "string" ? fn["arguments"] : "{}"
                      }
                    }
                  ]
                }
              }
            ]
          })
        )
      }
      controller.enqueue(
        sseChunk({
          choices: [{ index: 0, delta: {}, finish_reason: finishReason }]
        })
      )
      controller.enqueue(
        sseChunk({
          id: typeof completion["id"] === "string" ? completion["id"] : "chatcmpl-oa-anthropic",
          object: "chat.completion.chunk",
          model,
          choices: [],
          usage: usage ?? {
            prompt_tokens: 0,
            completion_tokens: 0,
            prompt_tokens_details: { cached_tokens: 0 }
          }
        })
      )
      controller.enqueue(SSE_DONE_BYTES)
      controller.close()
    }
  })
}

/**
 * Translates an Anthropic `/v1/messages` SSE stream into OpenAI `/chat/completions`
 * SSE chunks. Guarantees AT MOST ONE delta field per chunk (`reasoning_content` OR
 * `content` OR single-element `tool_calls[0]`) to stay strictly compatible with
 * `oa-worker`'s `flawed_wire_parse_openai_sse` parser (256-`JvNode` cap + early returns).
 */
export const anthropicSseToOpenAiSse = (
  upstream: ReadableStream<Uint8Array>,
  model: string
): ReadableStream<Uint8Array> => {
  const decoder = new TextDecoder()
  let buffer = ""
  let inputTokens = 0
  let cacheReadTokens = 0
  let cacheWriteTokens = 0
  let outputTokens = 0
  let nextToolIndex = 0
  const blockIndexToToolIndex = new Map<number, number>()
  let doneSent = false

  const emitDone = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (doneSent) return
    doneSent = true
    const totalPromptTokens = inputTokens + cacheReadTokens + cacheWriteTokens
    controller.enqueue(
      sseChunk({
        id: "chatcmpl-oa-anthropic",
        object: "chat.completion.chunk",
        model,
        choices: [],
        usage: {
          prompt_tokens: totalPromptTokens,
          completion_tokens: outputTokens,
          total_tokens: totalPromptTokens + outputTokens,
          prompt_tokens_details: {
            cached_tokens: cacheReadTokens,
            ...(cacheWriteTokens > 0 ? { cache_write_tokens: cacheWriteTokens } : {})
          }
        }
      })
    )
    controller.enqueue(SSE_DONE_BYTES)
  }

  const handleDataJson = (
    dataStr: string,
    controller: ReadableStreamDefaultController<Uint8Array>
  ) => {
    const decoded = decodeJsonUnknownOption(dataStr)
    const parsed = Option.isSome(decoded) ? asRec(decoded.value) : null
    if (!parsed) return
    const evType = typeof parsed["type"] === "string" ? parsed["type"] : ""

    if (evType === "message_start") {
      const msg = asRec(parsed["message"])
      const usage = asRec(msg?.["usage"])
      if (usage) {
        if (typeof usage["input_tokens"] === "number") inputTokens = usage["input_tokens"]
        if (typeof usage["cache_read_input_tokens"] === "number") {
          cacheReadTokens = usage["cache_read_input_tokens"]
        }
        if (typeof usage["cache_creation_input_tokens"] === "number") {
          cacheWriteTokens = usage["cache_creation_input_tokens"]
        }
      }
      return
    }

    if (evType === "content_block_start") {
      const idx = typeof parsed["index"] === "number" ? parsed["index"] : -1
      const block = asRec(parsed["content_block"])
      if (block && block["type"] === "tool_use") {
        const toolIdx = nextToolIndex++
        if (idx >= 0) blockIndexToToolIndex.set(idx, toolIdx)
        const id = typeof block["id"] === "string" ? block["id"] : `call_${toolIdx}`
        const name = typeof block["name"] === "string" ? block["name"] : "tool"
        controller.enqueue(
          sseChunk({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: toolIdx,
                      id,
                      type: "function",
                      function: { name, arguments: "" }
                    }
                  ]
                }
              }
            ]
          })
        )
      }
      return
    }

    if (evType === "content_block_delta") {
      const idx = typeof parsed["index"] === "number" ? parsed["index"] : -1
      const delta = asRec(parsed["delta"])
      if (!delta) return
      const dType = typeof delta["type"] === "string" ? delta["type"] : ""
      if (dType === "thinking_delta" && typeof delta["thinking"] === "string" && delta["thinking"].length > 0) {
        controller.enqueue(
          sseChunk({
            choices: [{ index: 0, delta: { reasoning_content: delta["thinking"] } }]
          })
        )
      } else if (dType === "text_delta" && typeof delta["text"] === "string" && delta["text"].length > 0) {
        controller.enqueue(
          sseChunk({
            choices: [{ index: 0, delta: { content: delta["text"] } }]
          })
        )
      } else if (
        dType === "input_json_delta" &&
        typeof delta["partial_json"] === "string" &&
        delta["partial_json"].length > 0
      ) {
        const toolIdx = blockIndexToToolIndex.get(idx) ?? Math.max(0, nextToolIndex - 1)
        controller.enqueue(
          sseChunk({
            choices: [
              {
                index: 0,
                delta: {
                  tool_calls: [
                    {
                      index: toolIdx,
                      function: { arguments: delta["partial_json"] }
                    }
                  ]
                }
              }
            ]
          })
        )
      }
      return
    }

    if (evType === "message_delta") {
      const usage = asRec(parsed["usage"])
      if (usage) {
        if (typeof usage["input_tokens"] === "number") {
          inputTokens = usage["input_tokens"]
        }
        if (typeof usage["cache_read_input_tokens"] === "number") {
          cacheReadTokens = usage["cache_read_input_tokens"]
        }
        if (typeof usage["cache_creation_input_tokens"] === "number") {
          cacheWriteTokens = usage["cache_creation_input_tokens"]
        }
        if (typeof usage["output_tokens"] === "number") {
          outputTokens = usage["output_tokens"]
        }
      }
      const delta = asRec(parsed["delta"])
      const stopReason = typeof delta?.["stop_reason"] === "string" ? delta["stop_reason"] : ""
      if (stopReason.length > 0) {
        const finishReason =
          stopReason === "tool_use"
            ? "tool_calls"
            : stopReason === "max_tokens"
              ? "length"
              : stopReason === "refusal"
                ? "refusal"
                : "stop"
        controller.enqueue(
          sseChunk({
            choices: [{ index: 0, delta: {}, finish_reason: finishReason }]
          })
        )
      }
      return
    }

    if (evType === "message_stop") {
      emitDone(controller)
      return
    }

    if (evType === "error") {
      const err = asRec(parsed["error"])
      const msg = redactProviderSecrets(
        typeof err?.["message"] === "string" ? err["message"] : "Anthropic stream error"
      )
      controller.enqueue(sseChunk({ error: { message: msg } }))
      emitDone(controller)
    }
  }

  const flushLine = (
    rawLine: string,
    controller: ReadableStreamDefaultController<Uint8Array>
  ) => {
    const line = rawLine.replace(/\r$/, "")
    if (line.startsWith("data:")) {
      const payload = line.slice(5).trim()
      if (payload.length > 0 && payload !== "[DONE]") {
        handleDataJson(payload, controller)
      }
    }
  }

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = upstream.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let nl = buffer.indexOf("\n")
          while (nl !== -1) {
            flushLine(buffer.slice(0, nl), controller)
            buffer = buffer.slice(nl + 1)
            nl = buffer.indexOf("\n")
          }
        }
        buffer += decoder.decode()
        let nl = buffer.indexOf("\n")
        while (nl !== -1) {
          flushLine(buffer.slice(0, nl), controller)
          buffer = buffer.slice(nl + 1)
          nl = buffer.indexOf("\n")
        }
        if (buffer.trim().length > 0) {
          flushLine(buffer, controller)
          buffer = ""
        }
        emitDone(controller)
        controller.close()
      } catch (err) {
        const msg = redactProviderSecrets(err instanceof Error ? err.message : String(err))
        controller.enqueue(sseChunk({ error: { message: msg } }))
        emitDone(controller)
        controller.close()
      } finally {
        reader.releaseLock()
      }
    }
  })
}

/**
 * Translates an OpenAI `/chat/completions` request (emitted by `oa-worker`) into a
 * Google Gemini `:streamGenerateContent` payload.
 *
 * Critical quirk handled: `oa-worker.coax:3283` omits `name` on `role: "tool"`
 * messages when `!is_local`. We recover `name` from the matching `tool_call_id`
 * in preceding `assistant.tool_calls` before building `functionResponse`.
 */
export const openaiToGeminiRequest = (
  body: Record<string, unknown>
): { readonly model: string; readonly payload: Record<string, unknown> } => {
  const rawModel = typeof body["model"] === "string" ? body["model"] : ""
  const cleanModel = stripProviderModelPrefix(rawModel) || "gemini-2.5-pro"
  const rawMessages = Array.isArray(body["messages"]) ? body["messages"] : []

  // First pass: recover tool function names by `tool_call_id`
  const toolNameByCallId = new Map<string, string>()
  for (const item of rawMessages) {
    const msg = asRec(item)
    if (!msg || msg["role"] !== "assistant" || !Array.isArray(msg["tool_calls"])) continue
    for (const rawTc of msg["tool_calls"]) {
      const tc = asRec(rawTc)
      const fn = asRec(tc?.["function"])
      const id = typeof tc?.["id"] === "string" ? tc["id"] : ""
      const name = typeof fn?.["name"] === "string" ? fn["name"] : ""
      if (id.length > 0 && name.length > 0) {
        toolNameByCallId.set(id, name)
      }
    }
  }

  const systemParts: Array<{ readonly text: string }> = []
  const contents: Array<{ readonly role: "user" | "model"; readonly parts: Array<Record<string, unknown>> }> = []

  const pushContent = (role: "user" | "model", parts: Array<Record<string, unknown>>) => {
    if (parts.length === 0) return
    const prev = contents[contents.length - 1]
    if (prev && prev.role === role) {
      prev.parts.push(...parts)
    } else {
      contents.push({ role, parts: [...parts] })
    }
  }

  for (const item of rawMessages) {
    const msg = asRec(item)
    if (!msg) continue
    const role = typeof msg["role"] === "string" ? msg["role"] : ""

    if (role === "system" || role === "developer") {
      const sysText = extractMessageText(msg["content"]).trim()
      if (sysText.length > 0) systemParts.push({ text: sysText })
      continue
    }

    if (role === "tool") {
      const callId = typeof msg["tool_call_id"] === "string" ? msg["tool_call_id"] : ""
      const explicitName = typeof msg["name"] === "string" ? msg["name"].trim() : ""
      const recoveredName = explicitName || toolNameByCallId.get(callId) || "tool"
      const outputText = extractMessageText(msg["content"])
      pushContent("user", [
        {
          functionResponse: {
            name: recoveredName,
            ...(callId.length > 0 ? { id: callId } : {}),
            response: { output: outputText }
          }
        }
      ])
      continue
    }

    if (role === "assistant") {
      const parts: Array<Record<string, unknown>> = []
      const text = extractMessageText(msg["content"])
      if (text.length > 0) parts.push({ text })
      if (Array.isArray(msg["tool_calls"])) {
        for (const rawTc of msg["tool_calls"]) {
          const tc = asRec(rawTc)
          const fn = asRec(tc?.["function"])
          if (!tc || !fn) continue
          const name = typeof fn["name"] === "string" ? fn["name"] : ""
          if (!name) continue
          const id = typeof tc["id"] === "string" && tc["id"].length > 0 ? tc["id"] : undefined
          parts.push({
            functionCall: {
              name,
              ...(id !== undefined ? { id } : {}),
              args: safeJsonParseObject(fn["arguments"])
            }
          })
        }
      }
      pushContent("model", parts)
      continue
    }

    // User message
    const parts: Array<Record<string, unknown>> = []
    const content = msg["content"]
    if (typeof content === "string") {
      if (content.length > 0) parts.push({ text: content })
    } else if (Array.isArray(content)) {
      for (const part of content) {
        const p = asRec(part)
        if (!p) continue
        if (p["type"] === "text" && typeof p["text"] === "string" && p["text"].length > 0) {
          parts.push({ text: p["text"] })
        } else if (p["type"] === "image_url") {
          const imgObj = asRec(p["image_url"])
          const imgUrl = typeof imgObj?.["url"] === "string" ? imgObj["url"] : ""
          const dataUrl = parseDataUrl(imgUrl)
          if (dataUrl) {
            parts.push({
              inlineData: {
                mimeType: dataUrl.mediaType,
                data: dataUrl.data
              }
            })
          }
        }
      }
    }
    pushContent("user", parts)
  }

  const functionDeclarations: Array<Record<string, unknown>> = []
  if (Array.isArray(body["tools"])) {
    for (const rawTool of body["tools"]) {
      const t = asRec(rawTool)
      const fn = asRec(t?.["function"])
      if (!fn || typeof fn["name"] !== "string" || fn["name"].trim().length === 0) continue
      functionDeclarations.push({
        name: fn["name"],
        ...(typeof fn["description"] === "string" ? { description: fn["description"] } : {}),
        ...(typeof fn["parameters"] === "object" && fn["parameters"] !== null
          ? { parameters: fn["parameters"] }
          : {})
      })
    }
    functionDeclarations.sort((a, b) =>
      String(a["name"] ?? "").localeCompare(String(b["name"] ?? ""))
    )
  }

  const generationConfig: Record<string, unknown> = {}
  const maxOut =
    typeof body["max_tokens"] === "number" && Number.isFinite(body["max_tokens"])
      ? Math.floor(body["max_tokens"])
      : typeof body["max_completion_tokens"] === "number" &&
          Number.isFinite(body["max_completion_tokens"])
        ? Math.floor(body["max_completion_tokens"])
        : undefined
  if (maxOut !== undefined && maxOut > 0) {
    generationConfig["maxOutputTokens"] = maxOut
  }
  if (typeof body["temperature"] === "number" && Number.isFinite(body["temperature"])) {
    generationConfig["temperature"] = body["temperature"]
  }
  if (typeof body["reasoning_effort"] === "string" && body["reasoning_effort"].trim().length > 0) {
    const level = body["reasoning_effort"].trim().toLowerCase()
    if (/^gemini-2\.5(?:-|$)/i.test(cleanModel)) {
      const thinkingBudget =
        level === "none" || level === "off"
          ? 0
          : level === "low"
            ? 2048
            : level === "medium"
              ? 8192
              : 24576
      generationConfig["thinkingConfig"] = {
        includeThoughts: thinkingBudget > 0,
        thinkingBudget
      }
    } else {
      generationConfig["thinkingConfig"] = {
        includeThoughts: true,
        thinkingLevel:
          level === "low" ? "LOW" : level === "medium" ? "MEDIUM" : "HIGH"
      }
    }
  }

  const payload: Record<string, unknown> = {
    contents
  }
  if (systemParts.length > 0) {
    payload["systemInstruction"] = { parts: systemParts }
  }
  if (functionDeclarations.length > 0) {
    payload["tools"] = [{ functionDeclarations }]
  }
  if (Object.keys(generationConfig).length > 0) {
    payload["generationConfig"] = generationConfig
  }

  return { model: cleanModel, payload }
}

/**
 * Translates a Google Gemini `:streamGenerateContent?alt=sse` stream into
 * single-field-per-chunk OpenAI `/chat/completions` SSE lines.
 */
export const geminiSseToOpenAiSse = (
  upstream: ReadableStream<Uint8Array>,
  model: string
): ReadableStream<Uint8Array> => {
  const decoder = new TextDecoder()
  let buffer = ""
  let toolIndex = 0
  let emittedToolCall = false
  let promptTokens = 0
  let completionTokens = 0
  let cachedTokens = 0
  let doneSent = false

  const emitDone = (controller: ReadableStreamDefaultController<Uint8Array>) => {
    if (doneSent) return
    doneSent = true
    controller.enqueue(
      sseChunk({
        id: "chatcmpl-oa-google",
        object: "chat.completion.chunk",
        model,
        choices: [],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          prompt_tokens_details: { cached_tokens: cachedTokens }
        }
      })
    )
    controller.enqueue(SSE_DONE_BYTES)
  }

  const handleDataJson = (
    dataStr: string,
    controller: ReadableStreamDefaultController<Uint8Array>
  ) => {
    const decoded = decodeJsonUnknownOption(dataStr)
    const parsed = Option.isSome(decoded) ? asRec(decoded.value) : null
    if (!parsed) return

    const err = asRec(parsed["error"])
    if (err) {
      const msg = redactProviderSecrets(
        typeof err["message"] === "string" ? err["message"] : "Google stream error"
      )
      controller.enqueue(sseChunk({ error: { message: msg } }))
      return
    }

    const usageMeta = asRec(parsed["usageMetadata"])
    if (usageMeta) {
      if (typeof usageMeta["promptTokenCount"] === "number") {
        promptTokens = usageMeta["promptTokenCount"]
      }
      const cand =
        typeof usageMeta["candidatesTokenCount"] === "number"
          ? usageMeta["candidatesTokenCount"]
          : 0
      const thoughts =
        typeof usageMeta["thoughtsTokenCount"] === "number" ? usageMeta["thoughtsTokenCount"] : 0
      if (cand + thoughts > 0) completionTokens = cand + thoughts
      if (typeof usageMeta["cachedContentTokenCount"] === "number") {
        cachedTokens = usageMeta["cachedContentTokenCount"]
      }
    }

    const candidates = Array.isArray(parsed["candidates"]) ? parsed["candidates"] : []
    const first = asRec(candidates[0])
    if (!first) return
    const content = asRec(first["content"])
    const parts = Array.isArray(content?.["parts"]) ? content["parts"] : []

    for (const rawPart of parts) {
      const part = asRec(rawPart)
      if (!part) continue
      if (part["thought"] === true && typeof part["text"] === "string" && part["text"].length > 0) {
        controller.enqueue(
          sseChunk({
            choices: [{ index: 0, delta: { reasoning_content: part["text"] } }]
          })
        )
      } else if (typeof part["text"] === "string" && part["text"].length > 0) {
        controller.enqueue(
          sseChunk({
            choices: [{ index: 0, delta: { content: part["text"] } }]
          })
        )
      } else {
        const fc = asRec(part["functionCall"])
        if (fc && typeof fc["name"] === "string" && fc["name"].length > 0) {
          const idx = toolIndex++
          emittedToolCall = true
          const id = typeof fc["id"] === "string" && fc["id"].length > 0 ? fc["id"] : `call_gemini_${idx}`
          controller.enqueue(
            sseChunk({
              choices: [
                {
                  index: 0,
                  delta: {
                    tool_calls: [
                      {
                        index: idx,
                        id,
                        type: "function",
                        function: {
                          name: fc["name"],
                          arguments: JSON.stringify(fc["args"] ?? {})
                        }
                      }
                    ]
                  }
                }
              ]
            })
          )
        }
      }
    }

    const finishReason = typeof first["finishReason"] === "string" ? first["finishReason"] : ""
    if (finishReason.length > 0) {
      const mapped =
        emittedToolCall && finishReason === "STOP"
          ? "tool_calls"
          : finishReason === "MAX_TOKENS"
            ? "length"
            : finishReason === "SAFETY" || finishReason === "RECITATION"
              ? "refusal"
              : "stop"
      controller.enqueue(
        sseChunk({
          choices: [{ index: 0, delta: {}, finish_reason: mapped }]
        })
      )
    }
  }

  const flushLine = (
    rawLine: string,
    controller: ReadableStreamDefaultController<Uint8Array>
  ) => {
    const line = rawLine.replace(/\r$/, "")
    if (line.startsWith("data:")) {
      const payload = line.slice(5).trim()
      if (payload.length > 0 && payload !== "[DONE]") {
        handleDataJson(payload, controller)
      }
    }
  }

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const reader = upstream.getReader()
      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          buffer += decoder.decode(value, { stream: true })
          let nl = buffer.indexOf("\n")
          while (nl !== -1) {
            flushLine(buffer.slice(0, nl), controller)
            buffer = buffer.slice(nl + 1)
            nl = buffer.indexOf("\n")
          }
        }
        buffer += decoder.decode()
        let nl = buffer.indexOf("\n")
        while (nl !== -1) {
          flushLine(buffer.slice(0, nl), controller)
          buffer = buffer.slice(nl + 1)
          nl = buffer.indexOf("\n")
        }
        if (buffer.trim().length > 0) {
          flushLine(buffer, controller)
          buffer = ""
        }
        emitDone(controller)
        controller.close()
      } catch (err) {
        const msg = redactProviderSecrets(err instanceof Error ? err.message : String(err))
        controller.enqueue(sseChunk({ error: { message: msg } }))
        emitDone(controller)
        controller.close()
      } finally {
        reader.releaseLock()
      }
    }
  })
}

export const geminiJsonToOpenAiChatCompletion = (
  raw: Record<string, unknown>,
  fallbackModel: string
): Record<string, unknown> => {
  const candidates = Array.isArray(raw["candidates"]) ? raw["candidates"] : []
  const first = asRec(candidates[0])
  const content = asRec(first?.["content"])
  const parts = Array.isArray(content?.["parts"]) ? content["parts"] : []
  const textParts: Array<string> = []
  const reasoningParts: Array<string> = []
  const toolCalls: Array<Record<string, unknown>> = []

  for (const rawPart of parts) {
    const part = asRec(rawPart)
    if (!part) continue
    if (part["thought"] === true && typeof part["text"] === "string" && part["text"].length > 0) {
      reasoningParts.push(part["text"])
    } else if (typeof part["text"] === "string" && part["text"].length > 0) {
      textParts.push(part["text"])
    } else {
      const fc = asRec(part["functionCall"])
      if (fc && typeof fc["name"] === "string" && fc["name"].length > 0) {
        const idx = toolCalls.length
        const id =
          typeof fc["id"] === "string" && fc["id"].length > 0 ? fc["id"] : `call_gemini_${idx}`
        toolCalls.push({
          id,
          type: "function",
          function: {
            name: fc["name"],
            arguments: JSON.stringify(fc["args"] ?? {})
          }
        })
      }
    }
  }

  const rawFinish = typeof first?.["finishReason"] === "string" ? first["finishReason"] : ""
  const finishReason =
    toolCalls.length > 0 && (rawFinish === "STOP" || rawFinish === "")
      ? "tool_calls"
      : rawFinish === "MAX_TOKENS"
        ? "length"
        : rawFinish === "SAFETY" || rawFinish === "RECITATION"
          ? "refusal"
          : "stop"
  const usageMeta = asRec(raw["usageMetadata"])
  const promptTokens =
    typeof usageMeta?.["promptTokenCount"] === "number" ? usageMeta["promptTokenCount"] : 0
  const cand =
    typeof usageMeta?.["candidatesTokenCount"] === "number" ? usageMeta["candidatesTokenCount"] : 0
  const thoughts =
    typeof usageMeta?.["thoughtsTokenCount"] === "number" ? usageMeta["thoughtsTokenCount"] : 0
  const completionTokens = cand + thoughts
  const cachedTokens =
    typeof usageMeta?.["cachedContentTokenCount"] === "number"
      ? usageMeta["cachedContentTokenCount"]
      : 0

  const message: Record<string, unknown> = {
    role: "assistant",
    content: textParts.length > 0 ? textParts.join("") : null
  }
  if (reasoningParts.length > 0) {
    message["reasoning_content"] = reasoningParts.join("")
  }
  if (toolCalls.length > 0) {
    message["tool_calls"] = toolCalls
  }

  return {
    id: "chatcmpl-oa-google",
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: fallbackModel,
    choices: [{ index: 0, message, finish_reason: finishReason }],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
      prompt_tokens_details: { cached_tokens: cachedTokens }
    }
  }
}

// ---- Loopback Provider Proxy & Token Broker Factory ----

interface CachedCredential {
  readonly provider: SandboxProviderKind
  readonly credential: SandboxExecutionCredential
  readonly expiresAtMs: number
  readonly tokenExpiresAtMs?: number | undefined
}

const hasUnsafeRawUrlPath = (rawUrl: string | undefined): boolean => {
  const rawPath = (rawUrl ?? "").split(/[?#]/, 1)[0] ?? ""
  if (rawPath.length === 0 || rawPath.length > 1024) return true
  if (/[\x00-\x1f\x7f\\@]/.test(rawPath)) return true
  if (rawPath.includes("..") || rawPath.includes("//")) return true
  const lower = rawPath.toLowerCase()
  if (
    lower.includes("%2e") ||
    lower.includes("%2f") ||
    lower.includes("%5c") ||
    lower.includes("%00") ||
    lower.includes("%40")
  ) {
    return true
  }
  return false
}

const isSafeUpstreamSubpath = (subpath: string): boolean => {
  if (!subpath.startsWith("/") || subpath.length > 512) return false
  if (/[\x00-\x1f\x7f\\@]/.test(subpath)) return false
  if (subpath.includes("..") || subpath.includes("//")) return false
  const lower = subpath.toLowerCase()
  if (
    lower.includes("%2e") ||
    lower.includes("%2f") ||
    lower.includes("%5c") ||
    lower.includes("%00") ||
    lower.includes("%40")
  ) {
    return false
  }
  return true
}

const STRIPPED_PASSTHROUGH_QUERY_KEYS = new Set([
  "key",
  "api_key",
  "apikey",
  "access_token",
  "auth",
  "token"
])

const sanitizePassthroughSearch = (rawSearch: string): string => {
  if (!rawSearch) return ""
  const sp = new URLSearchParams(rawSearch.startsWith("?") ? rawSearch.slice(1) : rawSearch)
  for (const key of Array.from(sp.keys())) {
    if (STRIPPED_PASSTHROUGH_QUERY_KEYS.has(key.toLowerCase())) {
      sp.delete(key)
    }
  }
  const encoded = sp.toString()
  return encoded.length > 0 ? `?${encoded}` : ""
}

const isSupportedAnthropicPassthrough = (subpath: string): string | null => {
  if (!isSafeUpstreamSubpath(subpath)) return null
  if (subpath === "/v1/messages" || subpath === "/messages") return "/v1/messages"
  if (subpath === "/v1/messages/count_tokens" || subpath === "/messages/count_tokens") {
    return "/v1/messages/count_tokens"
  }
  if (subpath === "/v1/models" || subpath === "/models") return "/v1/models"
  return null
}

const isSupportedOpenAiPassthrough = (subpath: string): string | null => {
  if (!isSafeUpstreamSubpath(subpath)) return null
  if (subpath === "/v1/responses" || subpath === "/responses") return "/v1/responses"
  if (subpath === "/v1/models" || subpath === "/models") return "/v1/models"
  return null
}

const isSupportedGooglePassthrough = (subpath: string): string | null => {
  if (!isSafeUpstreamSubpath(subpath)) return null
  if (subpath.startsWith("/v1beta/") || subpath.startsWith("/v1/")) return subpath
  return null
}

const parseJsonObjectOr400 = (raw: Buffer): Record<string, unknown> => {
  const decoded = decodeJsonUnknownOption(raw.toString("utf8") || "{}")
  if (Option.isNone(decoded)) {
    throw Object.assign(new Error("Request body must be valid JSON."), { httpStatus: 400 })
  }
  const rec = asRec(decoded.value)
  if (!rec) {
    throw Object.assign(new Error("Request body must be a JSON object."), { httpStatus: 400 })
  }
  return rec
}

const parseUpstreamJsonObjectOr502 = (rawText: string): Record<string, unknown> => {
  const decoded = decodeJsonUnknownOption(rawText)
  if (Option.isNone(decoded)) {
    throw Object.assign(new Error("Upstream provider returned malformed JSON."), { httpStatus: 502 })
  }
  const rec = asRec(decoded.value)
  if (!rec) {
    throw Object.assign(new Error("Upstream provider returned non-object JSON."), { httpStatus: 502 })
  }
  return rec
}

const joinBaseAndPath = (baseOrigin: string, targetPath: string): string => {
  const cleanBase = baseOrigin.replace(/\/+$/, "")
  const cleanPath = targetPath.startsWith("/") ? targetPath : `/${targetPath}`
  // Avoid double `/v1/v1/...` when custom baseUrl already ends in `/v1`
  if (cleanBase.endsWith("/v1") && cleanPath.startsWith("/v1/")) {
    return `${cleanBase}${cleanPath.slice(3)}`
  }
  return `${cleanBase}${cleanPath}`
}

const getCredentialBaseUrl = (cred: SandboxExecutionCredential): string | undefined => {
  if (cred.kind === "managed_credits") return undefined
  return cred.baseUrl
}

const getCredentialExpiresAtMs = (cred: SandboxExecutionCredential): number | undefined =>
  cred.kind === "oauth_subscription" ? cred.expiresAtMs : undefined

export const createLoopbackProviderProxy = (
  opts: LoopbackProviderProxyOptions = {}
): LoopbackProviderProxy => {
  const fetchFn = opts.fetchImpl ?? fetch
  const timeoutMs = opts.upstreamTimeoutMs ?? DEFAULT_UPSTREAM_TIMEOUT_MS
  const nowFn = opts.now ?? (() => Date.now())

  const sessions = new Map<string, ProviderProxySessionBinding>()
  const sessionGenerations = new Map<string, number>()
  const credentialCache = new Map<string, CachedCredential>()
  let nextSessionGeneration = 1
  let inflightTokenBrokerJobs = 0

  const cacheKeyFor = (session: ProviderProxySessionBinding): string =>
    `${session.sessionId}\0${session.providerAccountId}`

  const computeCacheExpiry = (tokenExpiresAtMs?: number | undefined): number => {
    const now = nowFn()
    const maxAt = now + CREDENTIAL_CACHE_MAX_TTL_MS
    if (tokenExpiresAtMs !== undefined && Number.isFinite(tokenExpiresAtMs)) {
      return Math.min(maxAt, Math.max(now, tokenExpiresAtMs - CREDENTIAL_REFRESH_LEAD_MS))
    }
    return maxAt
  }

  const registerSession = (binding: ProviderProxySessionBinding) => {
    // Evict any stale cache entries for this sessionId (e.g. on provider switch)
    for (const k of Array.from(credentialCache.keys())) {
      if (k.startsWith(`${binding.sessionId}\0`)) {
        credentialCache.delete(k)
      }
    }
    sessions.set(binding.sessionId, binding)
    sessionGenerations.set(binding.sessionId, nextSessionGeneration++)
    if (binding.initialCredential) {
      const tokenExp = getCredentialExpiresAtMs(binding.initialCredential)
      credentialCache.set(cacheKeyFor(binding), {
        provider: binding.provider,
        credential: binding.initialCredential,
        expiresAtMs: computeCacheExpiry(tokenExp),
        ...(tokenExp !== undefined ? { tokenExpiresAtMs: tokenExp } : {})
      })
    }
  }

  const evictSession = (sessionId: string) => {
    sessions.delete(sessionId)
    sessionGenerations.delete(sessionId)
    for (const k of Array.from(credentialCache.keys())) {
      if (k.startsWith(`${sessionId}\0`)) {
        credentialCache.delete(k)
      }
    }
  }

  const clearAll = () => {
    sessions.clear()
    sessionGenerations.clear()
    credentialCache.clear()
  }

  const findSessionByProxySecret = (candidate: string): ProviderProxySessionBinding | null => {
    if (candidate.length === 0) return null
    for (const binding of sessions.values()) {
      if (safeEqualSecret(candidate, binding.providerProxySecret)) {
        return binding
      }
    }
    return null
  }

  const findSessionByTokenSecret = (candidate: string): ProviderProxySessionBinding | null => {
    if (candidate.length === 0) return null
    for (const binding of sessions.values()) {
      // Strictly reject desktopSecret and providerProxySecret on `/local/provider-token`!
      if (
        (binding.desktopSecret && safeEqualSecret(candidate, binding.desktopSecret)) ||
        safeEqualSecret(candidate, binding.providerProxySecret)
      ) {
        return null
      }
      if (safeEqualSecret(candidate, binding.providerTokenSecret)) {
        return binding
      }
    }
    return null
  }

  const resolveSessionCredential = async (
    session: ProviderProxySessionBinding,
    forceRefresh: boolean
  ): Promise<ResolvedCredentialEntry> => {
    const key = cacheKeyFor(session)
    const now = nowFn()
    if (!forceRefresh) {
      const cached = credentialCache.get(key)
      if (cached && cached.expiresAtMs > now) {
        return {
          provider: cached.provider,
          credential: cached.credential,
          ...(cached.tokenExpiresAtMs !== undefined ? { expiresAtMs: cached.tokenExpiresAtMs } : {})
        }
      }
    }

    if (opts.resolveCredential) {
      const expectedGen = sessionGenerations.get(session.sessionId)
      const fresh = await opts.resolveCredential({
        sessionId: session.sessionId,
        accountId: session.accountId,
        providerAccountId: session.providerAccountId,
        provider: session.provider,
        ...(session.tokenBrokerUrl !== undefined ? { tokenBrokerUrl: session.tokenBrokerUrl } : {}),
        forceRefresh
      })
      const tokenExp = fresh.expiresAtMs ?? getCredentialExpiresAtMs(fresh.credential)
      // Guard against re-populating RAM cache if session was evicted or replaced during await
      if (
        expectedGen !== undefined &&
        sessionGenerations.get(session.sessionId) === expectedGen &&
        sessions.get(session.sessionId) === session
      ) {
        credentialCache.set(key, {
          provider: fresh.provider,
          credential: fresh.credential,
          expiresAtMs: computeCacheExpiry(tokenExp),
          ...(tokenExp !== undefined ? { tokenExpiresAtMs: tokenExp } : {})
        })
      }
      return fresh
    }

    if (session.initialCredential && !forceRefresh) {
      const tokenExp = getCredentialExpiresAtMs(session.initialCredential)
      return {
        provider: session.provider,
        credential: session.initialCredential,
        ...(tokenExp !== undefined ? { expiresAtMs: tokenExp } : {})
      }
    }

    throw new Error("No execution credentials available for this provider session.")
  }

  const resolveUpstreamOrigin = (
    provider: ProxyProviderName,
    cred: SandboxExecutionCredential
  ): { readonly ok: true; readonly origin: string } | { readonly ok: false; readonly message: string } => {
    let validatedVertexLocation: string | undefined
    if (cred.kind === "vertex_adc") {
      const projCheck = validateGcpProject(cred.gcpProject)
      if (!projCheck.ok) return { ok: false, message: projCheck.message }
      const locCheck = validateGcpLocation(cred.gcpLocation.trim() || "us-central1")
      if (!locCheck.ok) return { ok: false, message: locCheck.message }
      validatedVertexLocation = locCheck.value
    }

    let validatedAwsRegion: string | undefined
    if (cred.kind === "bedrock") {
      const regionCheck = validateAwsRegion(cred.awsRegion.trim() || "us-east-1")
      if (!regionCheck.ok) return { ok: false, message: regionCheck.message }
      validatedAwsRegion = regionCheck.value
    }

    const customBase = getCredentialBaseUrl(cred)
    if (customBase !== undefined && customBase.trim().length > 0) {
      // Unconditional strict SSRF validation on every custom baseUrl — zero bypasses!
      const validated = validateProviderBaseUrl(customBase)
      if (!validated.ok) {
        return { ok: false, message: validated.message }
      }
      return { ok: true, origin: validated.url }
    }

    if (cred.kind === "vertex_adc") {
      const defaultOrigin =
        provider === "anthropic"
          ? opts.defaultUpstreamOrigins?.anthropic
          : opts.defaultUpstreamOrigins?.google
      if (defaultOrigin) return { ok: true, origin: defaultOrigin.replace(/\/+$/, "") }
      const candidate =
        validatedVertexLocation === "global"
          ? "https://aiplatform.googleapis.com"
          : `https://${validatedVertexLocation}-aiplatform.googleapis.com`
      const verified = validateProviderBaseUrl(candidate)
      if (!verified.ok) return { ok: false, message: verified.message }
      return { ok: true, origin: verified.url }
    }

    if (cred.kind === "bedrock") {
      const defaultAnthropic = opts.defaultUpstreamOrigins?.anthropic
      if (defaultAnthropic) return { ok: true, origin: defaultAnthropic.replace(/\/+$/, "") }
      const candidate = `https://bedrock-runtime.${validatedAwsRegion}.amazonaws.com`
      const verified = validateProviderBaseUrl(candidate)
      if (!verified.ok) return { ok: false, message: verified.message }
      return { ok: true, origin: verified.url }
    }

    if (provider === "anthropic") {
      return {
        ok: true,
        origin: (opts.defaultUpstreamOrigins?.anthropic ?? DEFAULT_ANTHROPIC_ORIGIN).replace(
          /\/+$/,
          ""
        )
      }
    }
    if (provider === "openai") {
      return {
        ok: true,
        origin: (opts.defaultUpstreamOrigins?.openai ?? DEFAULT_OPENAI_ORIGIN).replace(/\/+$/, "")
      }
    }
    return {
      ok: true,
      origin: (opts.defaultUpstreamOrigins?.google ?? DEFAULT_GOOGLE_ORIGIN).replace(/\/+$/, "")
    }
  }

  const buildUpstreamHeaders = (
    req: http.IncomingMessage,
    provider: ProxyProviderName,
    cred: SandboxExecutionCredential,
    forceJsonContentType: boolean
  ): Record<string, string> => {
    const headers: Record<string, string> = {}
    for (const [key, val] of Object.entries(req.headers)) {
      const lower = key.toLowerCase()
      if (STRIPPED_UPSTREAM_REQUEST_HEADERS.has(lower)) continue
      if (typeof val === "string") headers[lower] = val
      else if (Array.isArray(val) && val.length > 0 && typeof val[0] === "string") {
        headers[lower] = val[0]
      }
    }
    if (forceJsonContentType) {
      headers["content-type"] = "application/json"
    }

    if (provider === "anthropic") {
      if (cred.kind === "vertex_adc" || (cred.kind === "bedrock" && !cred.baseUrl)) {
        delete headers["anthropic-version"]
      } else if (!headers["anthropic-version"]) {
        headers["anthropic-version"] = "2023-06-01"
      }
      if (cred.kind === "api_key") {
        headers["x-api-key"] = cred.apiKey
      } else if (cred.kind === "setup_token") {
        headers["authorization"] = `Bearer ${cred.accessToken}`
      } else if (cred.kind === "bedrock" && cred.bedrockApiKey) {
        headers["authorization"] = `Bearer ${cred.bedrockApiKey}`
      } else if (cred.kind === "vertex_adc" && cred.accessToken) {
        headers["authorization"] = `Bearer ${cred.accessToken}`
      }
    } else if (provider === "openai") {
      if (cred.kind === "api_key") {
        headers["authorization"] = `Bearer ${cred.apiKey}`
        if (cred.organizationId) {
          headers["openai-organization"] = cred.organizationId
        }
      } else if (cred.kind === "oauth_subscription") {
        headers["authorization"] = `Bearer ${cred.accessToken}`
      }
    } else if (provider === "google") {
      if (cred.kind === "api_key") {
        headers["x-goog-api-key"] = cred.apiKey
      } else if (cred.kind === "oauth_subscription") {
        headers["authorization"] = `Bearer ${cred.accessToken}`
      } else if (cred.kind === "vertex_adc" && cred.accessToken) {
        headers["authorization"] = `Bearer ${cred.accessToken}`
      }
    }

    return headers
  }

  const fetchWithTimeoutAndNoRedirect = async (
    targetUrl: string,
    init: RequestInit
  ): Promise<Response> => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      return await fetchFn(targetUrl, {
        ...init,
        redirect: "error",
        signal: controller.signal
      })
    } finally {
      clearTimeout(timer)
    }
  }

  const handleUsageLimitOrErrorResponse = async (
    res: http.ServerResponse,
    session: ProviderProxySessionBinding,
    provider: ProxyProviderName,
    upRes: Response
  ) => {
    const rawBody = await upRes.text().catch(() => "")
    const limit = classifyProviderUsageLimit({
      provider,
      providerAccountId: session.providerAccountId,
      status: upRes.status,
      headers: upRes.headers,
      body: rawBody,
      text: rawBody,
      nowMs: nowFn()
    })
    if (limit) {
      try {
        await opts.onUsageLimit?.(session, limit)
      } catch {
        // non-fatal status callback failure
      }
      const messageWithReset =
        limit.resetAtMs !== undefined && !limit.message.includes("reset_at_ms=")
          ? `${limit.message} (reset_at_ms=${limit.resetAtMs})`
          : limit.message
      sendProxyJson(res, 429, {
        error: {
          type: "rate_limit_error",
          code: "usage_limit",
          message: redactProviderSecrets(messageWithReset),
          ...(limit.resetAtMs !== undefined ? { reset_at_ms: limit.resetAtMs } : {}),
          usage_limit: limit
        },
        ...(limit.resetAtMs !== undefined ? { reset_at_ms: limit.resetAtMs } : {}),
        usage_limit: limit
      })
      return
    }

    const safeMessage = redactProviderSecrets(
      rawBody.trim() || `Upstream ${provider} request failed with HTTP ${upRes.status}`
    ).slice(0, 2048)
    sendProxyJson(res, upRes.status >= 400 && upRes.status < 600 ? upRes.status : 502, {
      error: {
        message: safeMessage,
        status: upRes.status
      }
    })
  }

  const pipeWebStreamToNodeResponse = async (
    stream: ReadableStream<Uint8Array>,
    res: http.ServerResponse
  ) => {
    const reader = stream.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (res.writableEnded || res.destroyed) {
          await reader.cancel().catch(() => undefined)
          break
        }
        res.write(value)
      }
    } finally {
      reader.releaseLock()
      if (!res.writableEnded && !res.destroyed) {
        res.end()
      }
    }
  }

  const handleTokenBroker = async (
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> => {
    if (req.method !== "POST") {
      sendProxyJson(res, 405, { error: "Method not allowed" })
      return
    }
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendProxyJson(res, 403, { error: "Loopback access only" })
      return
    }
    const tokenSecret = extractTokenSecretFromRequest(req)
    const session = findSessionByTokenSecret(tokenSecret)
    if (!session) {
      sendProxyJson(res, 401, { error: "Invalid provider token broker secret" })
      return
    }
    if (inflightTokenBrokerJobs >= MAX_TOKEN_BROKER_JOBS) {
      sendProxyJson(res, 429, { error: "Token broker concurrency limit exceeded" })
      return
    }
    inflightTokenBrokerJobs += 1
    try {
      let rawBody: Buffer
      try {
        rawBody = await readBoundedBody(req, MAX_TOKEN_BROKER_BODY_BYTES)
      } catch (err) {
        if (err instanceof BodyTooLargeError) {
          sendProxyJson(res, 413, { error: err.message })
          return
        }
        sendProxyJson(res, 400, { error: "Failed to read request body" })
        return
      }

      let parsedBody: Record<string, unknown> = {}
      if (rawBody.length > 0) {
        const decoded = decodeJsonUnknownOption(rawBody.toString("utf8"))
        if (Option.isNone(decoded)) {
          sendProxyJson(res, 400, { error: "Malformed JSON body" })
          return
        }
        const parsed = asRec(decoded.value)
        if (!parsed) {
          sendProxyJson(res, 400, { error: "Request body must be a JSON object" })
          return
        }
        parsedBody = parsed
      }

      const forceRefresh = parsedBody["forceRefresh"] === true
      const resolved = await resolveSessionCredential(session, forceRefresh)
      const cred = resolved.credential
      let shortLivedToken = ""
      let expiresAtMs = resolved.expiresAtMs

      if (cred.kind === "oauth_subscription") {
        shortLivedToken = cred.accessToken
        expiresAtMs = cred.expiresAtMs ?? expiresAtMs
      } else if (cred.kind === "setup_token") {
        shortLivedToken = cred.accessToken
      } else if (cred.kind === "vertex_adc" && cred.accessToken) {
        shortLivedToken = cred.accessToken
      } else {
        sendProxyJson(res, 400, {
          error: `Credential kind "${cred.kind}" does not support short-lived OAuth access-token brokering.`
        })
        return
      }

      if (!shortLivedToken) {
        sendProxyJson(res, 502, { error: "Resolved credential did not include an access token." })
        return
      }

      // Strictly return ONLY short-lived access token metadata — NEVER refreshToken/clientSecret!
      sendProxyJson(res, 200, {
        token: shortLivedToken,
        tokenType: "Bearer",
        ...(expiresAtMs !== undefined ? { expiresAtMs } : {}),
        provider: resolved.provider
      })
    } catch (err) {
      if (res.headersSent || res.writableEnded) {
        if (!res.writableEnded && !res.destroyed) res.end()
        return
      }
      const msg = redactProviderSecrets(err instanceof Error ? err.message : String(err))
      sendProxyJson(res, 502, { error: msg })
    } finally {
      inflightTokenBrokerJobs = Math.max(0, inflightTokenBrokerJobs - 1)
    }
  }

  const handleProviderProxy = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    provider: ProxyProviderName,
    subpath: string,
    search: string
  ): Promise<void> => {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
      sendProxyJson(res, 403, { error: "Loopback access only" })
      return
    }
    const secret = extractProxySecretFromRequest(req)
    const session = findSessionByProxySecret(secret)
    if (!session) {
      sendProxyJson(res, 401, { error: "Invalid provider proxy session secret" })
      return
    }
    if (session.provider !== "openagents" && session.provider !== provider) {
      sendProxyJson(res, 403, {
        error: `Session is bound to provider "${session.provider}" and cannot proxy "${provider}".`
      })
      return
    }
    if (hasUnsafeRawUrlPath(req.url)) {
      sendProxyJson(res, 400, { error: "Invalid upstream provider path" })
      return
    }

    let rawBody: Buffer = Buffer.alloc(0)
    if (req.method !== "GET" && req.method !== "HEAD") {
      try {
        rawBody = await readBoundedBody(req, MAX_PROVIDER_PROXY_BODY_BYTES)
      } catch (err) {
        if (err instanceof BodyTooLargeError) {
          sendProxyJson(res, 413, { error: err.message })
          return
        }
        sendProxyJson(res, 400, { error: "Failed to read request body" })
        return
      }
    }

    const executeUpstream = async (forceRefresh: boolean): Promise<{
      readonly upRes: Response
      readonly cred: SandboxExecutionCredential
      readonly mode:
        | "anthropic_chat_translate"
        | "anthropic_chat_json"
        | "google_chat_translate"
        | "google_chat_json"
        | "passthrough"
      readonly model: string
    }> => {
      const resolved = await resolveSessionCredential(session, forceRefresh)
      const cred = resolved.credential
      if (cred.kind === "bedrock" && !cred.bedrockApiKey) {
        throw Object.assign(
          new Error(
            "Amazon Bedrock IAM SigV4 signing is not supported by the loopback proxy; provide a Bedrock API key."
          ),
          { httpStatus: 501 }
        )
      }
      const originRes = resolveUpstreamOrigin(provider, cred)
      if (!originRes.ok) {
        throw Object.assign(new Error(originRes.message), { httpStatus: 400 })
      }
      const origin = originRes.origin
      const requireSafeModelId = (rawModel: string): string => {
        const check = validateUpstreamModelId(rawModel)
        if (!check.ok) {
          throw Object.assign(new Error(check.message), { httpStatus: 400 })
        }
        return check.value
      }

      // Route A: OpenAI-compatible `/chat/completions` translation for Phase A `oa-worker`
      const isChatCompletions =
        req.method === "POST" &&
        (subpath === "/chat/completions" || subpath === "/v1/chat/completions")

      if (isChatCompletions && provider === "anthropic") {
        const parsed = parseJsonObjectOr400(rawBody)
        const wantsStream = parsed["stream"] !== false
        const anthropicReq = openaiToAnthropicRequest(parsed)
        const model = typeof anthropicReq["model"] === "string" ? anthropicReq["model"] : "claude"
        const headers = buildUpstreamHeaders(req, "anthropic", cred, true)

        let targetUrl: string
        let bodyPayload: Record<string, unknown>
        if (cred.kind === "vertex_adc") {
          const safeModel = requireSafeModelId(model)
          const vertexBody: Record<string, unknown> = {
            ...anthropicReq,
            anthropic_version: "vertex-2023-10-16"
          }
          delete vertexBody["model"]
          const loc = cred.gcpLocation.trim() || "us-central1"
          const vertexPath = `/v1/projects/${encodeURIComponent(cred.gcpProject.trim())}/locations/${encodeURIComponent(loc)}/publishers/anthropic/models/${encodeURIComponent(safeModel)}:${wantsStream ? "streamRawPredict" : "rawPredict"}`
          targetUrl = joinBaseAndPath(origin, vertexPath)
          headers["accept"] = wantsStream ? "text/event-stream" : "application/json"
          bodyPayload = vertexBody
        } else if (cred.kind === "bedrock" && !cred.baseUrl) {
          const safeModel = requireSafeModelId(model)
          const bedrockBody: Record<string, unknown> = {
            ...anthropicReq,
            anthropic_version: "bedrock-2023-05-31"
          }
          delete bedrockBody["model"]
          delete bedrockBody["stream"]
          targetUrl = joinBaseAndPath(origin, `/model/${encodeURIComponent(safeModel)}/invoke`)
          headers["accept"] = "application/json"
          bodyPayload = bedrockBody
        } else {
          targetUrl = joinBaseAndPath(origin, "/v1/messages")
          headers["accept"] = wantsStream ? "text/event-stream" : "application/json"
          bodyPayload = anthropicReq
        }

        const upRes = await fetchWithTimeoutAndNoRedirect(targetUrl, {
          method: "POST",
          headers,
          body: JSON.stringify(bodyPayload)
        })
        return {
          upRes,
          cred,
          mode: wantsStream ? "anthropic_chat_translate" : "anthropic_chat_json",
          model
        }
      }

      if (isChatCompletions && provider === "openai") {
        const parsed = parseJsonObjectOr400(rawBody)
        const normalized = normalizeOpenAiChatRequest(parsed)
        const model = typeof normalized["model"] === "string" ? normalized["model"] : "gpt-5"
        const targetUrl = joinBaseAndPath(origin, "/v1/chat/completions")
        const headers = buildUpstreamHeaders(req, "openai", cred, true)
        const upRes = await fetchWithTimeoutAndNoRedirect(targetUrl, {
          method: "POST",
          headers,
          body: JSON.stringify(normalized)
        })
        return { upRes, cred, mode: "passthrough", model }
      }

      if (isChatCompletions && provider === "google") {
        const parsed = parseJsonObjectOr400(rawBody)
        const wantsStream = parsed["stream"] !== false
        const { model, payload } = openaiToGeminiRequest(parsed)
        const safeModel = requireSafeModelId(model)
        const loc = cred.kind === "vertex_adc" ? cred.gcpLocation.trim() || "us-central1" : ""
        const geminiPath =
          cred.kind === "vertex_adc"
            ? `/v1/projects/${encodeURIComponent(cred.gcpProject.trim())}/locations/${encodeURIComponent(loc)}/publishers/google/models/${encodeURIComponent(safeModel)}:${wantsStream ? "streamGenerateContent?alt=sse" : "generateContent"}`
            : `/v1beta/models/${encodeURIComponent(safeModel)}:${wantsStream ? "streamGenerateContent?alt=sse" : "generateContent"}`
        const targetUrl = joinBaseAndPath(origin, geminiPath)
        const headers = buildUpstreamHeaders(req, "google", cred, true)
        headers["accept"] = wantsStream ? "text/event-stream" : "application/json"
        const upRes = await fetchWithTimeoutAndNoRedirect(targetUrl, {
          method: "POST",
          headers,
          body: JSON.stringify(payload)
        })
        return {
          upRes,
          cred,
          mode: wantsStream ? "google_chat_translate" : "google_chat_json",
          model: safeModel
        }
      }

      // Route B: Phase B native pass-through paths
      let normalizedPath: string | null = null
      if (provider === "anthropic") {
        normalizedPath = isSupportedAnthropicPassthrough(subpath)
      } else if (provider === "openai") {
        normalizedPath = isSupportedOpenAiPassthrough(subpath)
      } else if (provider === "google") {
        normalizedPath = isSupportedGooglePassthrough(subpath)
      }

      if (!normalizedPath) {
        throw Object.assign(
          new Error(`Unsupported proxy path "${subpath}" for provider "${provider}".`),
          { httpStatus: 404 }
        )
      }

      // Adapt Anthropic `/v1/messages` passthrough for Vertex AI and Bedrock API-key backends
      if (
        provider === "anthropic" &&
        req.method === "POST" &&
        normalizedPath === "/v1/messages" &&
        cred.kind === "vertex_adc"
      ) {
        const parsed = parseJsonObjectOr400(rawBody)
        const rawModel = typeof parsed["model"] === "string" ? parsed["model"] : ""
        const model = requireSafeModelId(stripProviderModelPrefix(rawModel) || "claude-sonnet-4-6")
        const wantsStream = parsed["stream"] === true
        const vertexBody: Record<string, unknown> = {
          ...parsed,
          anthropic_version: "vertex-2023-10-16"
        }
        delete vertexBody["model"]
        const loc = cred.gcpLocation.trim() || "us-central1"
        const vertexPath = `/v1/projects/${encodeURIComponent(cred.gcpProject.trim())}/locations/${encodeURIComponent(loc)}/publishers/anthropic/models/${encodeURIComponent(model)}:${wantsStream ? "streamRawPredict" : "rawPredict"}`
        const headers = buildUpstreamHeaders(req, "anthropic", cred, true)
        const upRes = await fetchWithTimeoutAndNoRedirect(joinBaseAndPath(origin, vertexPath), {
          method: "POST",
          headers,
          body: JSON.stringify(vertexBody)
        })
        return { upRes, cred, mode: "passthrough", model }
      }

      if (
        provider === "anthropic" &&
        req.method === "POST" &&
        normalizedPath === "/v1/messages" &&
        cred.kind === "bedrock" &&
        !cred.baseUrl
      ) {
        const parsed = parseJsonObjectOr400(rawBody)
        const rawModel = typeof parsed["model"] === "string" ? parsed["model"] : ""
        const model = requireSafeModelId(stripProviderModelPrefix(rawModel) || "claude-sonnet-4-6")
        const bedrockBody: Record<string, unknown> = {
          ...parsed,
          anthropic_version: "bedrock-2023-05-31"
        }
        delete bedrockBody["model"]
        delete bedrockBody["stream"]
        const headers = buildUpstreamHeaders(req, "anthropic", cred, true)
        headers["accept"] = "application/json"
        const upRes = await fetchWithTimeoutAndNoRedirect(
          joinBaseAndPath(origin, `/model/${encodeURIComponent(model)}/invoke`),
          {
            method: "POST",
            headers,
            body: JSON.stringify(bedrockBody)
          }
        )
        return { upRes, cred, mode: "passthrough", model }
      }

      const targetUrl = `${joinBaseAndPath(origin, normalizedPath)}${sanitizePassthroughSearch(search)}`
      const headers = buildUpstreamHeaders(req, provider, cred, false)
      const upRes = await fetchWithTimeoutAndNoRedirect(targetUrl, {
        method: req.method ?? "POST",
        headers,
        ...(req.method !== "GET" && req.method !== "HEAD" && rawBody.length > 0
          ? { body: new Uint8Array(rawBody.buffer, rawBody.byteOffset, rawBody.byteLength) as BodyInit }
          : {})
      })
      return { upRes, cred, mode: "passthrough", model: "" }
    }

    try {
      let attempt = await executeUpstream(false)
      // Retry once on 401 for short-lived OAuth subscription and Vertex ADC credentials
      if (
        attempt.upRes.status === 401 &&
        (attempt.cred.kind === "oauth_subscription" || attempt.cred.kind === "vertex_adc") &&
        opts.resolveCredential
      ) {
        // Consume/cancel body before retrying
        await attempt.upRes.body?.cancel().catch(() => undefined)
        attempt = await executeUpstream(true)
      }

      const { upRes, mode, model } = attempt
      if (!upRes.ok) {
        await handleUsageLimitOrErrorResponse(res, session, provider, upRes)
        return
      }

      try {
        await opts.onProviderSuccess?.(session)
      } catch {
        // non-fatal
      }

      if (mode === "anthropic_chat_json") {
        const rawText = await upRes.text()
        const parsedJson = parseUpstreamJsonObjectOr502(rawText)
        sendProxyJson(res, 200, anthropicJsonToOpenAiChatCompletion(parsedJson, model))
        return
      }

      if (mode === "anthropic_chat_translate") {
        const upCt = (upRes.headers.get("content-type") ?? "").toLowerCase()
        if (upCt.includes("application/json")) {
          const rawText = await upRes.text()
          const parsedJson = parseUpstreamJsonObjectOr502(rawText)
          const sseStream = anthropicJsonToOpenAiSseStream(parsedJson, model)
          res.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-store",
            connection: "keep-alive"
          })
          await pipeWebStreamToNodeResponse(sseStream, res)
          return
        }
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
          connection: "keep-alive"
        })
        if (upRes.body) {
          await pipeWebStreamToNodeResponse(anthropicSseToOpenAiSse(upRes.body, model), res)
          return
        }
        res.end()
        return
      }

      if (mode === "google_chat_json") {
        const rawText = await upRes.text()
        const parsedJson = parseUpstreamJsonObjectOr502(rawText)
        sendProxyJson(res, 200, geminiJsonToOpenAiChatCompletion(parsedJson, model))
        return
      }

      if (mode === "google_chat_translate" && upRes.body) {
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-store",
          connection: "keep-alive"
        })
        await pipeWebStreamToNodeResponse(geminiSseToOpenAiSse(upRes.body, model), res)
        return
      }

      const ct = upRes.headers.get("content-type") || "application/json"
      res.writeHead(upRes.status, {
        "content-type": ct,
        "cache-control": "no-store"
      })
      if (upRes.body) {
        await pipeWebStreamToNodeResponse(upRes.body, res)
      } else {
        const text = await upRes.text().catch(() => "")
        res.end(text)
      }
    } catch (err) {
      if (res.headersSent || res.writableEnded) {
        if (!res.writableEnded && !res.destroyed) res.end()
        return
      }
      const status =
        typeof (err as { httpStatus?: unknown })?.httpStatus === "number"
          ? ((err as { httpStatus: number }).httpStatus)
          : 502
      const msg = redactProviderSecrets(err instanceof Error ? err.message : String(err))
      sendProxyJson(res, status, { error: { message: msg } })
    }
  }

  const handleRequest: LoopbackProviderProxy["handleRequest"] = async (req, res, url) => {
    try {
      const rawUrlPath = (req.url ?? "").split(/[?#]/, 1)[0] ?? ""
      if (
        (rawUrlPath.startsWith("/local/providers/") ||
          url.pathname.startsWith("/local/providers/") ||
          (rawUrlPath.startsWith("/local/") && url.pathname === "/local/provider-token") ||
          url.pathname === "/local/provider-token") &&
        hasUnsafeRawUrlPath(req.url)
      ) {
        if (!isLoopbackAddress(req.socket.remoteAddress)) {
          sendProxyJson(res, 403, { error: "Loopback access only" })
          return true
        }
        sendProxyJson(res, 400, { error: "Invalid upstream provider path" })
        return true
      }

      const pathname = url.pathname
      if (pathname === "/local/provider-token") {
        await handleTokenBroker(req, res)
        return true
      }

      const match = /^\/local\/providers\/(anthropic|openai|google)(\/.*)?$/.exec(pathname)
      if (!match) return false
      const provider = match[1] as ProxyProviderName
      const subpath = match[2] && match[2].length > 0 ? match[2] : "/"
      await handleProviderProxy(req, res, provider, subpath, url.search)
      return true
    } catch (err) {
      if (res.headersSent || res.writableEnded) {
        if (!res.writableEnded && !res.destroyed) {
          try {
            res.end()
          } catch {
            res.destroy()
          }
        }
        return true
      }
      const msg = redactProviderSecrets(err instanceof Error ? err.message : String(err))
      sendProxyJson(res, 502, { error: { message: msg } })
      return true
    }
  }

  return {
    registerSession,
    evictSession,
    clearAll,
    getSessionCount: () => sessions.size,
    getCachedCredentialCount: () => credentialCache.size,
    handleRequest
  }
}

// ---- Cloud Sandbox Loopback Streamable HTTP MCP Gateway Handler (Strictly 5 Tools) ----

export type LocalGatewayOp = "skills" | "search" | "describe" | "call" | "execute" | "resume" | "resource"

const SUPPORTED_MCP_PROTOCOL_VERSIONS = new Set([
  "2026-07-28",
  "2025-11-25",
  "2025-06-18",
  "2025-03-26",
  "2024-11-05"
])
const DEFAULT_MCP_PROTOCOL_VERSION = "2025-03-26"
const MAX_LOCAL_GATEWAY_MCP_BODY_BYTES = 4 * 1024 * 1024

export const PROGRESSIVE_GATEWAY_MCP_TOOLS = [
  {
    name: "skills",
    title: "Browse Gateway Skills",
    description:
      "Browse or read curated connector playbooks and workflow guides bundled with the OpenAgents Progressive MCP Gateway.",
    inputSchema: {
      type: "object",
      properties: {
        namespace: { type: "string", description: "Optional skill namespace filter." },
        name: { type: "string", description: "Optional specific skill name." },
        file: { type: "string", description: "Optional relative file within the skill." },
        project_id: { type: "string", description: "Optional project scope override." }
      },
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "search",
    title: "Search Connected Tools",
    description:
      "Discover available tools across all connected MCP servers in the user's project without loading full schemas upfront.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Keyword or semantic filter query." },
        namespace: { type: "string", description: "Optional connector namespace filter." },
        project_id: { type: "string", description: "Optional project scope override." },
        limit: { type: "number", description: "Maximum number of results to return." },
        offset: { type: "number", description: "Pagination offset." }
      },
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "describe",
    title: "Describe Tool Schemas",
    description: "Fetch exact JSON input/output schemas for specific tool paths returned by `search`.",
    inputSchema: {
      type: "object",
      properties: {
        paths: {
          type: "array",
          items: { type: "string" },
          description: "Tool paths to inspect (for example `github/list_pull_requests`)."
        },
        project_id: { type: "string", description: "Optional project scope override." }
      },
      required: ["paths"],
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false
    }
  },
  {
    name: "call",
    title: "Call Connected Tools",
    description: "Invoke one or more connected MCP tools by path with validated JSON arguments.",
    inputSchema: {
      type: "object",
      properties: {
        calls: {
          oneOf: [{ type: "object" }, { type: "array", items: { type: "object" } }],
          description: "Single tool call object or array of tool call objects."
        },
        project_id: { type: "string", description: "Optional project scope override." }
      },
      required: ["calls"],
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true
    }
  },
  {
    name: "execute",
    title: "Execute Sandboxed Gateway Script",
    description:
      "Run a short sandboxed orchestration script that composes multiple gateway tool calls in one round trip.",
    inputSchema: {
      type: "object",
      properties: {
        code: { type: "string", description: "JavaScript snippet to execute inside the gateway sandbox." },
        project_id: { type: "string", description: "Optional project scope override." },
        max_tool_calls: { type: "number", description: "Optional tool call limit." },
        timeout_ms: { type: "number", description: "Optional execution timeout in milliseconds." }
      },
      required: ["code"],
      additionalProperties: false
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: true
    }
  }
] as const

const ALLOWED_GATEWAY_TOOL_NAMES = new Set<string>(
  PROGRESSIVE_GATEWAY_MCP_TOOLS.map((t) => t.name)
)

const extractGatewayErrorText = (body: unknown, status: number): string => {
  const rec = asRec(body)
  if (rec) {
    if (typeof rec["error"] === "string" && rec["error"].trim().length > 0) return rec["error"]
    const errObj = asRec(rec["error"])
    if (errObj && typeof errObj["message"] === "string" && errObj["message"].trim().length > 0) {
      return errObj["message"]
    }
    if (typeof rec["message"] === "string" && rec["message"].trim().length > 0) {
      return rec["message"]
    }
  }
  if (typeof body === "string" && body.trim().length > 0) return body.trim()
  return `Gateway request failed with HTTP ${status}`
}

export interface HandleLocalGatewayMcpRequestOptions {
  readonly req: http.IncomingMessage
  readonly res: http.ServerResponse
  readonly invokeOp: (
    op: LocalGatewayOp,
    args: Record<string, unknown>
  ) => Promise<{ readonly status: number; readonly body: unknown }>
}

/**
 * Zero-dependency Streamable HTTP MCP JSON-RPC 2.0 handler for Cloud Sandbox
 * `POST /local/gateway`. Exposes strictly the 5 Progressive Gateway tools
 * (`skills`, `search`, `describe`, `call`, `execute`) and delegates every call
 * to the bridge's pinned `invokeOp` helper (enforcing `live.accountId`,
 * `live.projectId`, and the Side-Effect Outbox).
 */
export const handleLocalGatewayMcpRequest = async (
  opts: HandleLocalGatewayMcpRequestOptions
): Promise<void> => {
  const { req, res, invokeOp } = opts
  if (req.method !== "POST") {
    sendProxyJson(
      res,
      405,
      { error: "Method not allowed; use POST for Streamable HTTP MCP." },
      { allow: "POST" }
    )
    return
  }

  let rawBody: Buffer
  try {
    rawBody = await readBoundedBody(req, MAX_LOCAL_GATEWAY_MCP_BODY_BYTES)
  } catch (err) {
    if (err instanceof BodyTooLargeError) {
      sendProxyJson(res, 413, {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32000, message: err.message }
      })
      return
    }
    sendProxyJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Failed to read request body" }
    })
    return
  }

  const decodedRpc = decodeJsonUnknownOption(rawBody.toString("utf8") || "")
  if (Option.isNone(decodedRpc)) {
    sendProxyJson(res, 400, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error: invalid JSON" }
    })
    return
  }

  const rpc = asRec(decodedRpc.value)
  const method = typeof rpc?.["method"] === "string" ? rpc["method"].trim() : ""
  if (!rpc || method.length === 0) {
    sendProxyJson(res, 400, {
      jsonrpc: "2.0",
      id: rpc?.["id"] ?? null,
      error: { code: -32600, message: "Invalid Request: expected JSON-RPC object with method" }
    })
    return
  }

  const id = rpc["id"]
  const params = asRec(rpc["params"]) ?? {}

  // JSON-RPC notifications (including `notifications/initialized`) return 202 with empty body
  if (id === undefined || method === "notifications/initialized") {
    if (!res.headersSent && !res.writableEnded) {
      res.writeHead(202, { "cache-control": "no-store" })
      res.end()
    }
    return
  }

  if (method === "initialize") {
    const reqVersion =
      typeof params["protocolVersion"] === "string" ? params["protocolVersion"].trim() : ""
    const protocolVersion = SUPPORTED_MCP_PROTOCOL_VERSIONS.has(reqVersion)
      ? reqVersion
      : DEFAULT_MCP_PROTOCOL_VERSION
    sendProxyJson(
      res,
      200,
      {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { listChanged: false }
          },
          serverInfo: {
            name: "openagents-mcp-gateway",
            version: "2.0.0"
          },
          instructions:
            "Use `search` to discover connected tools, `describe` to load exact schemas, `call` or `execute` to run tools, and `skills` to read connector guides."
        }
      },
      { "mcp-protocol-version": protocolVersion }
    )
    return
  }

  if (method === "ping") {
    sendProxyJson(res, 200, { jsonrpc: "2.0", id, result: {} })
    return
  }

  if (method === "tools/list") {
    sendProxyJson(res, 200, {
      jsonrpc: "2.0",
      id,
      result: { tools: PROGRESSIVE_GATEWAY_MCP_TOOLS }
    })
    return
  }

  if (method === "tools/call") {
    const name = typeof params["name"] === "string" ? params["name"].trim() : ""
    if (!ALLOWED_GATEWAY_TOOL_NAMES.has(name)) {
      sendProxyJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: `Unknown gateway tool: ${name || "(missing)"}` }
      })
      return
    }
    const rawArgs = params["arguments"]
    if (rawArgs !== undefined && !asRec(rawArgs)) {
      sendProxyJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: "Invalid params: tool arguments must be a JSON object." }
      })
      return
    }
    const args = asRec(rawArgs) ?? {}
    try {
      const outcome = await invokeOp(name as LocalGatewayOp, args)
      if (outcome.status >= 200 && outcome.status < 300) {
        const text =
          typeof outcome.body === "string"
            ? outcome.body
            : JSON.stringify(outcome.body ?? {})
        sendProxyJson(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text }],
            ...(asRec(outcome.body) ? { structuredContent: outcome.body } : {}),
            isError: false
          }
        })
        return
      }
      sendProxyJson(res, 200, {
        jsonrpc: "2.0",
        id,
        result: {
          content: [
            {
              type: "text",
              text: redactProviderSecrets(extractGatewayErrorText(outcome.body, outcome.status))
            }
          ],
          isError: true
        }
      })
    } catch (err) {
      const msg = redactProviderSecrets(err instanceof Error ? err.message : String(err))
      sendProxyJson(res, 200, {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: msg }],
          isError: true
        }
      })
    }
    return
  }

  if (method === "resources/read") {
    const uri = typeof params["uri"] === "string" ? params["uri"].trim() : ""
    if (uri.length === 0) {
      sendProxyJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: { code: -32602, message: "Invalid params: uri is required." }
      })
      return
    }
    try {
      const outcome = await invokeOp("resource", { uri })
      if (outcome.status >= 200 && outcome.status < 300) {
        const bodyRec = asRec(outcome.body)
        const mimeType =
          typeof bodyRec?.["mimeType"] === "string"
            ? bodyRec["mimeType"]
            : "application/json"
        const text =
          typeof bodyRec?.["text"] === "string"
            ? bodyRec["text"]
            : typeof outcome.body === "string"
              ? outcome.body
              : JSON.stringify(outcome.body ?? {})
        sendProxyJson(res, 200, {
          jsonrpc: "2.0",
          id,
          result: { contents: [{ uri, mimeType, text }] }
        })
        return
      }
      sendProxyJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32002,
          message: redactProviderSecrets(extractGatewayErrorText(outcome.body, outcome.status))
        }
      })
    } catch (err) {
      sendProxyJson(res, 200, {
        jsonrpc: "2.0",
        id,
        error: {
          code: -32002,
          message: redactProviderSecrets(err instanceof Error ? err.message : String(err))
        }
      })
    }
    return
  }

  sendProxyJson(res, 200, {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` }
  })
}
