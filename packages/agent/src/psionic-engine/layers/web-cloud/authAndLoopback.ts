/**
 * Cloud inference auth resolution (BYO loopback proxy, Cloud Bearer, Vertex ADC),
 * strict `--zdr` / `confidential/*` non-downgrade verification (`#14680`),
 * single-flight proactive Vertex ADC token refresh, Linux sandbox `/local/*`
 * loopback proxy client, and structured unified diff builder for `WebCloudSandboxLayer`.
 */
import crypto from "node:crypto"
import fsp from "node:fs/promises"
import * as Clock from "effect/Clock"
import * as Deferred from "effect/Deferred"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import { HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http"
import * as Option from "effect/Option"
import * as Ref from "effect/Ref"
import * as Schema from "effect/Schema"
import * as Semaphore from "effect/Semaphore"
import { recordNonFatalError } from "@openagentsinc/shared/error-format.ts"
import { isDirectVertexInferenceUrl } from "@openagentsinc/shared/vertex-thoughts.ts"
import type { WorkerFileDiff } from "@openagentsinc/shared/wire.ts"
import {
  CONFIDENTIAL_QWEN4_MODEL_ID,
  DEFAULT_NEON_MODEL_ID,
  isConfidentialQwen4ModelId
} from "../../../neonProviderPlugin.ts"
import { toTransportCauseError } from "../../errors.ts"
import { PsionicPolicyDeniedError } from "../../index.ts"

export const DEFAULT_CLOUD_CONTEXT_LIMIT_TOKENS = 1_000_000
export const VERTEX_PROACTIVE_REFRESH_MARGIN_MS = 10 * 60_000
export const MAX_DIFF_SNAPSHOT_BYTES = 512 * 1024
export const MAX_TOOL_ROUNDS_PER_TURN = 40

/**
 * Per-session Linux sandbox loopback secret env names preserved across `bash` secret scrubbing
 * so `/usr/local/bin/git-credential-oa`, `oa-mcp`, and `oa-chats` can reach `127.0.0.1` `/local/*`
 * proxies while parent control-plane/cloud tokens remain strictly scrubbed.
 */
export const SANDBOX_LOOPBACK_ENV_ALLOWLIST: ReadonlyArray<string> = [
  "OA_SANDBOX_SESSION_SECRET",
  "OA_SANDBOX_MCP_SECRET",
  "OA_SANDBOX_GATEWAY_SECRET",
  "OA_SANDBOX_MEMORY_SECRET",
  "OA_SANDBOX_CHATS_SECRET",
  "OA_GIT_CREDENTIAL_SECRET"
]

export type WebCloudInferenceMode = "byo_proxy" | "cloud_bearer" | "vertex_adc"

export interface WebCloudInferenceConfig {
  readonly mode: WebCloudInferenceMode
  readonly apiOrigin: string
  readonly inferenceUrl: string | undefined
  readonly initialAuthHeader: string | null
  readonly gcpProject?: string | undefined
  readonly gcpLocation?: string | undefined
  readonly credentialsPath?: string | undefined
  readonly confidentialQwen4Urls?: ReadonlyArray<string> | undefined
  readonly zdrDefault?: boolean | undefined
}

export interface MintedGcpToken {
  readonly accessToken: string
  readonly expiresAtMs: number
}

export interface VertexTokenManager {
  readonly getAuthHeaderEffect: (opts?: {
    readonly force?: boolean | undefined
  }) => Effect.Effect<string, WebCloudSandboxError>
  readonly getExpiresAtMs: () => number
}

export interface WebCloudRecallPair {
  readonly task: string
  readonly reply: string
}

export interface WebCloudAttachment {
  readonly mimeType: string
  readonly data: string
  readonly name?: string | undefined
}

export class WebCloudSandboxError extends Schema.TaggedError<WebCloudSandboxError>()(
  "WebCloudSandboxError",
  {
    code: Schema.String,
    status: Schema.optionalKey(Schema.Number),
    endedAlreadyEmitted: Schema.optionalKey(Schema.Boolean),
    message: Schema.String
  }
) {}

export const JsonRecordSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown))
export const decodeJsonRecordOption = Schema.decodeUnknownOption(JsonRecordSchema)

export const buildVertexOpenAiChatCompletionsUrl = (project: string, location: string): string => {
  const encodedProject = encodeURIComponent(project.trim())
  const cleanLocation = location.trim() || "us"
  const encodedLocation = encodeURIComponent(cleanLocation)
  if (cleanLocation === "global") {
    return `https://aiplatform.googleapis.com/v1/projects/${encodedProject}/locations/global/endpoints/openapi/chat/completions`
  }
  return `https://aiplatform.${encodedLocation}.rep.googleapis.com/v1/projects/${encodedProject}/locations/${encodedLocation}/endpoints/openapi/chat/completions`
}

export const resolveCloudAuthHeaderFromEnv = (
  env: Readonly<Record<string, string | undefined>>
): string | null => {
  const read = (key: string): string => (env[key] ?? "").trim()
  const explicit = read("OA_CLOUD_AUTH_HEADER")
  if (explicit.length > 0) return explicit
  const token =
    read("OA_ACCOUNT_ACCESS_TOKEN") || read("OA_CLOUD_TOKEN") || read("OPENROUTER_API_KEY")
  return token.length > 0 ? `Bearer ${token}` : null
}

export const resolveCloudApiOriginFromEnv = (
  env: Readonly<Record<string, string | undefined>>
): string => {
  const read = (key: string): string => (env[key] ?? "").trim()
  return (
    read("OA_CLOUD_ORIGIN") ||
    read("OPENAGENTS_API_ORIGIN") ||
    read("OA_AGENT_BASE_URL") ||
    "https://openagents.com"
  )
}

export const resolveCloudInferenceUrlFromEnv = (
  env: Readonly<Record<string, string | undefined>>
): string | undefined => {
  const read = (key: string): string => (env[key] ?? "").trim()
  const baseUrl = read("OA_AGENT_BASE_URL")
  if (baseUrl.length > 0) {
    return baseUrl.endsWith("/chat/completions") || baseUrl.endsWith("/api/v1/inference")
      ? baseUrl
      : `${baseUrl.replace(/\/+$/, "")}/chat/completions`
  }
  const explicit = read("OA_INFERENCE_URL")
  return explicit.length > 0 ? explicit : undefined
}

export const resolveWebCloudInferenceConfig = (
  env: Readonly<Record<string, string | undefined>> = {}
): WebCloudInferenceConfig => {
  const apiOrigin = resolveCloudApiOriginFromEnv(env)
  const read = (key: string): string => (env[key] ?? "").trim()
  const confUrls = [
    read("OA_CONFIDENTIAL_QWEN4_URL"),
    ...read("OA_CONFIDENTIAL_QWEN4_URLS").split(",")
  ]
    .map((u) => u.trim())
    .filter((u) => u.length > 0)
  const zdrDefault = read("OA_ZDR") === "1" || read("OA_ZDR").toLowerCase() === "true"

  const agentBaseUrl = read("OA_AGENT_BASE_URL")
  if (agentBaseUrl.length > 0) {
    const cleanBase = agentBaseUrl.replace(/\/+$/, "")
    const inferenceUrl = cleanBase.endsWith("/chat/completions")
      ? cleanBase
      : `${cleanBase}/chat/completions`
    const proxyKey = read("OPENROUTER_API_KEY")
    return {
      mode: "byo_proxy",
      apiOrigin,
      inferenceUrl,
      initialAuthHeader:
        proxyKey.length > 0 ? `Bearer ${proxyKey}` : resolveCloudAuthHeaderFromEnv(env),
      ...(confUrls.length > 0 ? { confidentialQwen4Urls: confUrls } : {}),
      ...(zdrDefault ? { zdrDefault } : {})
    }
  }

  const explicitAuth = resolveCloudAuthHeaderFromEnv(env)
  const explicitUrl = read("OA_INFERENCE_URL")
  if (explicitUrl.length > 0 || explicitAuth !== null) {
    return {
      mode: "cloud_bearer",
      apiOrigin,
      inferenceUrl: resolveCloudInferenceUrlFromEnv(env),
      initialAuthHeader: explicitAuth,
      ...(confUrls.length > 0 ? { confidentialQwen4Urls: confUrls } : {}),
      ...(zdrDefault ? { zdrDefault } : {})
    }
  }

  const gcpProject = read("OA_VERTEX_PROJECT") || read("GOOGLE_CLOUD_PROJECT")
  if (gcpProject.length > 0) {
    const gcpLocation = read("GOOGLE_CLOUD_LOCATION") || "us"
    const credentialsPath = read("GOOGLE_APPLICATION_CREDENTIALS") || undefined
    return {
      mode: "vertex_adc",
      apiOrigin,
      inferenceUrl: buildVertexOpenAiChatCompletionsUrl(gcpProject, gcpLocation),
      initialAuthHeader: null,
      gcpProject,
      gcpLocation,
      ...(credentialsPath !== undefined ? { credentialsPath } : {}),
      ...(confUrls.length > 0 ? { confidentialQwen4Urls: confUrls } : {}),
      ...(zdrDefault ? { zdrDefault } : {})
    }
  }

  return {
    mode: "cloud_bearer",
    apiOrigin,
    inferenceUrl: resolveCloudInferenceUrlFromEnv(env),
    initialAuthHeader: null,
    ...(confUrls.length > 0 ? { confidentialQwen4Urls: confUrls } : {}),
    ...(zdrDefault ? { zdrDefault } : {})
  }
}

export interface NormalizedCloudModelRoute {
  readonly wireModel: string
  readonly isConfidential: boolean
  readonly zdrRequired: boolean
}

export const isConfidentialCloudModelId = (rawModel: string | undefined | null): boolean => {
  const clean = (rawModel ?? "").trim().toLowerCase()
  return (
    clean.startsWith("confidential/") ||
    clean.startsWith("openagents/confidential/") ||
    isConfidentialQwen4ModelId(clean)
  )
}

export const normalizeCloudModelRoute = (
  rawModel: string | undefined,
  opts?: { readonly zdr?: boolean | undefined }
): NormalizedCloudModelRoute => {
  let trimmed = (rawModel ?? "").trim()
  let inlineZdr = false
  if (trimmed.endsWith(" --zdr")) {
    trimmed = trimmed.slice(0, -6).trim()
    inlineZdr = true
  } else if (trimmed.endsWith(":zdr")) {
    trimmed = trimmed.slice(0, -4).trim()
    inlineZdr = true
  }
  if (trimmed.length === 0) {
    trimmed = DEFAULT_NEON_MODEL_ID
  }
  if (trimmed.startsWith("oa:")) {
    const slug = trimmed.slice(3).trim()
    trimmed = slug.includes("/") ? slug : `google/${slug}`
  } else if (trimmed.startsWith("openagents/")) {
    trimmed = trimmed.slice("openagents/".length)
  }
  if (trimmed === "psionic-qwen4") {
    trimmed = CONFIDENTIAL_QWEN4_MODEL_ID
  }
  const isConfidential = isConfidentialCloudModelId(trimmed)
  const zdrRequired = Boolean(opts?.zdr) || inlineZdr || isConfidential
  return {
    wireModel: trimmed,
    isConfidential,
    zdrRequired
  }
}

export const enforceConfidentialZdrTarget = (input: {
  readonly route: NormalizedCloudModelRoute
  readonly mode: WebCloudInferenceMode
  readonly targetUrl: string
  readonly confidentialUrls?: ReadonlyArray<string> | undefined
}):
  | { readonly ok: true; readonly resolvedUrl: string }
  | { readonly ok: false; readonly error: PsionicPolicyDeniedError } => {
  const { route, mode, targetUrl, confidentialUrls } = input
  if (!route.isConfidential && !route.zdrRequired) {
    return { ok: true, resolvedUrl: targetUrl }
  }
  if (route.isConfidential && confidentialUrls && confidentialUrls.length > 0) {
    const firstConf = confidentialUrls[0]!.replace(/\/+$/, "")
    const confEndpoint =
      firstConf.endsWith("/chat/completions") || firstConf.endsWith("/api/v1/inference")
        ? firstConf
        : `${firstConf}/chat/completions`
    return { ok: true, resolvedUrl: confEndpoint }
  }
  if (mode === "vertex_adc" || isDirectVertexInferenceUrl(targetUrl)) {
    return {
      ok: false,
      error: new PsionicPolicyDeniedError({
        code: "zdr_non_downgrade",
        message: `Refusing to downgrade confidential/--zdr model '${route.wireModel}' to non-TEE Vertex endpoint (${targetUrl}).`
      })
    }
  }
  if (
    mode === "byo_proxy" &&
    /\/local\/providers\/(?:anthropic|openai|google)\b/i.test(targetUrl)
  ) {
    return {
      ok: false,
      error: new PsionicPolicyDeniedError({
        code: "zdr_non_downgrade",
        message: `Refusing to downgrade confidential/--zdr model '${route.wireModel}' to non-TEE BYO provider proxy (${targetUrl}).`
      })
    }
  }
  return { ok: true, resolvedUrl: targetUrl }
}

export const makeHttpClientFromFetch = (
  customFetch: (input: string | URL | Request, init?: RequestInit) => Promise<Response>
): HttpClient.HttpClient =>
  HttpClient.make((request, url) =>
    Effect.gen(function* () {
      const headers = new Headers()
      for (const [k, v] of Object.entries(request.headers)) {
        if (typeof v === "string") headers.set(k, v)
      }
      let body: BodyInit | undefined
      if (request.body._tag === "Uint8Array") {
        body = new Uint8Array(request.body.body)
      }
      const res = yield* Effect.tryPromise({
        try: () =>
          customFetch(url.toString(), {
            method: request.method,
            headers,
            ...(body !== undefined ? { body } : {})
          }),
        catch: (err) =>
          new HttpClientError.HttpClientError({
            reason: new HttpClientError.TransportError({
              request,
              cause: err,
              description: err instanceof Error ? err.message : String(err)
            })
          })
      })
      return HttpClientResponse.fromWeb(request, res)
    })
  )

const base64UrlEncode = (input: Buffer | string): string =>
  (typeof input === "string" ? Buffer.from(input, "utf8") : input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "")

interface ServiceAccountKey {
  readonly client_email: string
  readonly private_key: string
  readonly token_uri?: string | undefined
}

const readServiceAccountKeyEffect = (
  filePath: string | undefined
): Effect.Effect<ServiceAccountKey | null> => {
  if (!filePath || filePath.trim().length === 0) return Effect.succeed(null)
  return Effect.tryPromise({
    try: () => fsp.readFile(filePath, "utf8"),
    catch: toTransportCauseError
  }).pipe(
    Effect.flatMap((raw) => {
      const decoded = decodeJsonRecordOption(raw)
      if (Option.isNone(decoded)) return Effect.succeed(null)
      const parsed = decoded.value
      const email = typeof parsed["client_email"] === "string" ? parsed["client_email"].trim() : ""
      const pk = typeof parsed["private_key"] === "string" ? parsed["private_key"] : ""
      if (email.length > 0 && pk.includes("BEGIN")) {
        const tokenUri =
          typeof parsed["token_uri"] === "string" && parsed["token_uri"].trim().length > 0
            ? parsed["token_uri"].trim()
            : undefined
        return Effect.succeed<ServiceAccountKey>({
          client_email: email,
          private_key: pk,
          ...(tokenUri !== undefined ? { token_uri: tokenUri } : {})
        })
      }
      return Effect.succeed(null)
    }),
    Effect.catch((err) => {
      recordNonFatalError("webCloudSandbox", err.cause ?? err, "readServiceAccountKey")
      return Effect.succeed(null)
    })
  )
}

export const mintGcpAccessTokenEffect = Effect.fn("WebCloudSandbox.mintGcpAccessToken")(
  function* (opts: {
    readonly credentialsPath?: string | undefined
    readonly metadataUrl?: string | undefined
    readonly httpClient: HttpClient.HttpClient
  }) {
    const nowMs = yield* Clock.currentTimeMillis
    const nowSec = Math.floor(nowMs / 1000)
    const sa = yield* readServiceAccountKeyEffect(opts.credentialsPath)

    if (sa) {
      const tokenUri = sa.token_uri ?? "https://oauth2.googleapis.com/token"
      const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }))
      const claimSet = base64UrlEncode(
        JSON.stringify({
          iss: sa.client_email,
          scope: "https://www.googleapis.com/auth/cloud-platform",
          aud: tokenUri,
          iat: nowSec,
          exp: nowSec + 3600
        })
      )
      const signingInput = `${header}.${claimSet}`
      const signer = crypto.createSign("RSA-SHA256")
      signer.update(signingInput)
      signer.end()
      const signature = base64UrlEncode(signer.sign(sa.private_key))
      const formBody = new URLSearchParams({
        grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
        assertion: `${signingInput}.${signature}`
      }).toString()

      const req = HttpClientRequest.post(tokenUri).pipe(
        HttpClientRequest.setHeader("content-type", "application/x-www-form-urlencoded"),
        HttpClientRequest.bodyText(formBody, "application/x-www-form-urlencoded")
      )
      const res = yield* opts.httpClient.execute(req).pipe(
        Effect.mapError(
          (err) =>
            new WebCloudSandboxError({
              code: "vertex_sa_exchange_failed",
              message: `GCP SA token exchange failed: ${err.message}`
            })
        )
      )
      const rawBody = yield* res.text.pipe(Effect.orElseSucceed(() => ""))
      if (res.status < 200 || res.status >= 300) {
        return yield* new WebCloudSandboxError({
          code: "vertex_sa_exchange_failed",
          status: res.status,
          message: `GCP SA token exchange failed (${res.status}): ${rawBody.slice(0, 200)}`
        })
      }
      const decoded = decodeJsonRecordOption(rawBody)
      const token =
        Option.isSome(decoded) && typeof decoded.value["access_token"] === "string"
          ? decoded.value["access_token"]
          : ""
      if (token.length === 0) {
        return yield* new WebCloudSandboxError({
          code: "vertex_sa_empty_token",
          message: "GCP SA token exchange returned no access_token"
        })
      }
      const expiresInSec =
        Option.isSome(decoded) &&
        typeof decoded.value["expires_in"] === "number" &&
        decoded.value["expires_in"] > 0
          ? decoded.value["expires_in"]
          : 3600
      return {
        accessToken: token,
        expiresAtMs: nowMs + expiresInSec * 1000
      } satisfies MintedGcpToken
    }

    const metadataUrl =
      opts.metadataUrl ??
      "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token"
    const req = HttpClientRequest.get(metadataUrl).pipe(
      HttpClientRequest.setHeader("Metadata-Flavor", "Google")
    )
    const res = yield* opts.httpClient.execute(req).pipe(
      Effect.mapError(
        (err) =>
          new WebCloudSandboxError({
            code: "vertex_metadata_failed",
            message: `GCE metadata token fetch failed: ${err.message}`
          })
      )
    )
    const rawBody = yield* res.text.pipe(Effect.orElseSucceed(() => ""))
    if (res.status < 200 || res.status >= 300) {
      return yield* new WebCloudSandboxError({
        code: "vertex_metadata_failed",
        status: res.status,
        message: `GCE metadata token fetch failed (${res.status}): ${rawBody.slice(0, 200)}`
      })
    }
    const decoded = decodeJsonRecordOption(rawBody)
    const token =
      Option.isSome(decoded) && typeof decoded.value["access_token"] === "string"
        ? decoded.value["access_token"]
        : ""
    if (token.length === 0) {
      return yield* new WebCloudSandboxError({
        code: "vertex_metadata_empty_token",
        message: "GCE metadata token fetch returned no access_token"
      })
    }
    const expiresInSec =
      Option.isSome(decoded) &&
      typeof decoded.value["expires_in"] === "number" &&
      decoded.value["expires_in"] > 0
        ? decoded.value["expires_in"]
        : 1800
    return { accessToken: token, expiresAtMs: nowMs + expiresInSec * 1000 } satisfies MintedGcpToken
  }
)

export const makeVertexTokenManager = Effect.fn("WebCloudSandbox.makeVertexTokenManager")(
  function* (opts: {
    readonly mintEffect: () => Effect.Effect<MintedGcpToken, WebCloudSandboxError>
    readonly now?: (() => number) | undefined
    readonly refreshMarginMs?: number | undefined
    readonly onRefreshed?: ((header: string, expiresAtMs: number) => void) | undefined
  }) {
    const maxMarginMs = Math.max(60_000, opts.refreshMarginMs ?? VERTEX_PROACTIVE_REFRESH_MARGIN_MS)
    const stateRef = yield* Ref.make<{
      readonly header: string | null
      readonly expiresAtMs: number
      readonly refreshAtMs: number
    }>({ header: null, expiresAtMs: 0, refreshAtMs: 0 })
    const inFlightRef = yield* Ref.make<Deferred.Deferred<string, WebCloudSandboxError> | null>(
      null
    )
    const gate = yield* Semaphore.make(1)
    let latestExpiresMirror = 0

    const readNow = (): Effect.Effect<number> =>
      opts.now ? Effect.sync(opts.now) : Clock.currentTimeMillis

    const getAuthHeaderEffect = (req?: {
      readonly force?: boolean | undefined
    }): Effect.Effect<string, WebCloudSandboxError> =>
      Effect.gen(function* () {
        const force = req?.force === true
        const currentNow = yield* readNow()
        const cur = yield* Ref.get(stateRef)
        if (!force && cur.header !== null && currentNow < cur.refreshAtMs) {
          return cur.header
        }

        const existingFlight = yield* Ref.get(inFlightRef)
        if (existingFlight !== null) {
          return yield* Deferred.await(existingFlight)
        }

        return yield* gate.withPermits(1)(
          Effect.gen(function* () {
            const afterLockNow = yield* readNow()
            const afterLockState = yield* Ref.get(stateRef)
            if (
              !force &&
              afterLockState.header !== null &&
              afterLockNow < afterLockState.refreshAtMs
            ) {
              return afterLockState.header
            }
            const flight = yield* Deferred.make<string, WebCloudSandboxError>()
            yield* Ref.set(inFlightRef, flight)
            const mintExit = yield* Effect.exit(opts.mintEffect())
            yield* Ref.set(inFlightRef, null)
            if (Exit.isFailure(mintExit)) {
              yield* Deferred.done(flight, Exit.failCause(mintExit.cause))
              return yield* Effect.failCause(mintExit.cause)
            }
            const minted = mintExit.value
            const header = `Bearer ${minted.accessToken}`
            const ttlMs = Math.max(0, minted.expiresAtMs - afterLockNow)
            const effectiveMarginMs = Math.min(
              maxMarginMs,
              Math.max(60_000, Math.floor(ttlMs * 0.35))
            )
            const refreshAtMs = Math.max(
              afterLockNow + 1_000,
              minted.expiresAtMs - effectiveMarginMs
            )
            latestExpiresMirror = minted.expiresAtMs
            yield* Ref.set(stateRef, {
              header,
              expiresAtMs: minted.expiresAtMs,
              refreshAtMs
            })
            opts.onRefreshed?.(header, minted.expiresAtMs)
            yield* Deferred.succeed(flight, header)
            return header
          })
        )
      })

    return {
      getAuthHeaderEffect,
      getExpiresAtMs: () => latestExpiresMirror
    } satisfies VertexTokenManager
  }
)

export interface SandboxLoopbackProxyConfig {
  readonly baseUrl?: string | undefined
  readonly sessionSecret?: string | undefined
  readonly mcpUrl?: string | undefined
  readonly mcpSecret?: string | undefined
  readonly gatewayUrl?: string | undefined
  readonly gatewaySecret?: string | undefined
  readonly memoryUrl?: string | undefined
  readonly memorySecret?: string | undefined
  readonly chatsUrl?: string | undefined
  readonly chatsSecret?: string | undefined
  readonly gitCredentialUrl?: string | undefined
  readonly gitCredentialSecret?: string | undefined
  readonly providerProxyUrl?: string | undefined
  readonly providerProxySecret?: string | undefined
}

export const resolveSandboxLoopbackProxyConfig = (
  env: Readonly<Record<string, string | undefined>> = {}
): SandboxLoopbackProxyConfig => {
  const read = (key: string): string | undefined => {
    const val = (env[key] ?? "").trim()
    return val.length > 0 ? val : undefined
  }
  const baseUrl = read("OA_SANDBOX_BASE_URL")?.replace(/\/+$/, "")
  const sessionSecret = read("OA_SANDBOX_SESSION_SECRET")
  return {
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(sessionSecret !== undefined ? { sessionSecret } : {}),
    mcpUrl: read("OA_SANDBOX_MCP_URL") ?? (baseUrl ? `${baseUrl}/local/mcp` : undefined),
    mcpSecret: read("OA_SANDBOX_MCP_SECRET") ?? sessionSecret,
    gatewayUrl:
      read("OA_SANDBOX_GATEWAY_URL") ?? (baseUrl ? `${baseUrl}/local/gateway` : undefined),
    gatewaySecret: read("OA_SANDBOX_GATEWAY_SECRET") ?? sessionSecret,
    memoryUrl: read("OA_SANDBOX_MEMORY_URL") ?? (baseUrl ? `${baseUrl}/local/memory` : undefined),
    memorySecret: read("OA_SANDBOX_MEMORY_SECRET") ?? sessionSecret,
    chatsUrl: read("OA_SANDBOX_CHATS_URL") ?? (baseUrl ? `${baseUrl}/local/chats` : undefined),
    chatsSecret: read("OA_SANDBOX_CHATS_SECRET") ?? sessionSecret,
    gitCredentialUrl:
      read("OA_GIT_CREDENTIAL_URL") ?? (baseUrl ? `${baseUrl}/local/git-credential` : undefined),
    gitCredentialSecret: read("OA_GIT_CREDENTIAL_SECRET"),
    providerProxyUrl: read("OA_AGENT_BASE_URL"),
    providerProxySecret: read("OPENROUTER_API_KEY")
  }
}

export interface SandboxLoopbackProxyClient {
  readonly config: SandboxLoopbackProxyConfig
  readonly hasAnyEndpoint: boolean
  readonly callMcp: (
    op: "tools" | "skills" | "call",
    payload?: Readonly<Record<string, unknown>>
  ) => Effect.Effect<{ readonly status: number; readonly body: unknown }, WebCloudSandboxError>
  readonly callGateway: (
    op: "skills" | "search" | "describe" | "call" | "execute" | "resource",
    payload?: Readonly<Record<string, unknown>>
  ) => Effect.Effect<{ readonly status: number; readonly body: unknown }, WebCloudSandboxError>
  readonly callMemory: (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    subpath: "facts" | "verify",
    payloadOrQuery?: Readonly<Record<string, unknown>>
  ) => Effect.Effect<{ readonly status: number; readonly body: unknown }, WebCloudSandboxError>
  readonly callChats: (
    method: "GET" | "POST",
    subpath: string,
    payloadOrQuery?: Readonly<Record<string, unknown>>
  ) => Effect.Effect<{ readonly status: number; readonly body: unknown }, WebCloudSandboxError>
  readonly fetchGitCredential: (
    payload?: Readonly<Record<string, unknown>>
  ) => Effect.Effect<{ readonly token: string; readonly login: string }, WebCloudSandboxError>
}

export const makeSandboxLoopbackProxyClient = (
  config: SandboxLoopbackProxyConfig,
  httpClient: HttpClient.HttpClient
): SandboxLoopbackProxyClient => {
  const sendLoopbackJson = (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    targetUrl: string | undefined,
    headers: Readonly<Record<string, string | undefined>>,
    bodyObj?: Readonly<Record<string, unknown>>
  ): Effect.Effect<{ readonly status: number; readonly body: unknown }, WebCloudSandboxError> =>
    Effect.gen(function* () {
      if (!targetUrl || targetUrl.trim().length === 0) {
        return yield* new WebCloudSandboxError({
          code: "loopback_proxy_unconfigured",
          message: "Sandbox loopback proxy URL is not configured in this session"
        })
      }
      let finalUrl = targetUrl
      if ((method === "GET" || method === "DELETE") && bodyObj && Object.keys(bodyObj).length > 0) {
        const qs = new URLSearchParams()
        for (const [k, v] of Object.entries(bodyObj)) {
          if (v !== undefined && v !== null) qs.set(k, String(v))
        }
        const query = qs.toString()
        if (query.length > 0) {
          finalUrl = `${targetUrl}${targetUrl.includes("?") ? "&" : "?"}${query}`
        }
      }
      let req = HttpClientRequest.make(method)(finalUrl).pipe(
        HttpClientRequest.setHeader("accept", "application/json")
      )
      for (const [k, v] of Object.entries(headers)) {
        if (v && v.trim().length > 0) {
          req = HttpClientRequest.setHeader(req, k, v.trim())
        }
      }
      if (method !== "GET" && !(method === "DELETE" && finalUrl.includes("?")) && bodyObj) {
        req = HttpClientRequest.bodyText(req, JSON.stringify(bodyObj), "application/json")
      }
      const res = yield* httpClient.execute(req).pipe(
        Effect.mapError(
          (err) =>
            new WebCloudSandboxError({
              code: "loopback_proxy_network",
              message: `Sandbox loopback request failed (${method} ${finalUrl}): ${err.message}`
            })
        )
      )
      const text = yield* res.text.pipe(Effect.orElseSucceed(() => ""))
      const decoded = decodeJsonRecordOption(text)
      return {
        status: res.status,
        body: Option.isSome(decoded) ? decoded.value : { raw: text }
      }
    })

  const hasAnyEndpoint = Boolean(
    config.mcpUrl ||
    config.gatewayUrl ||
    config.memoryUrl ||
    config.chatsUrl ||
    config.gitCredentialUrl ||
    config.providerProxyUrl
  )

  return {
    config,
    hasAnyEndpoint,
    callMcp: (op, payload = {}) =>
      sendLoopbackJson(
        "POST",
        config.mcpUrl ? `${config.mcpUrl.replace(/\/+$/, "")}/${op}` : undefined,
        {
          "x-oa-session-secret": config.sessionSecret,
          "x-oa-mcp-secret": config.mcpSecret
        },
        payload
      ),
    callGateway: (op, payload = {}) =>
      sendLoopbackJson(
        "POST",
        config.gatewayUrl ? `${config.gatewayUrl.replace(/\/+$/, "")}/${op}` : undefined,
        {
          "x-oa-session-secret": config.sessionSecret,
          "x-oa-gateway-secret": config.gatewaySecret
        },
        payload
      ),
    callMemory: (method, subpath, payload = {}) =>
      sendLoopbackJson(
        method,
        config.memoryUrl ? `${config.memoryUrl.replace(/\/+$/, "")}/${subpath}` : undefined,
        {
          "x-oa-session-secret": config.sessionSecret,
          "x-oa-memory-secret": config.memorySecret
        },
        payload
      ),
    callChats: (method, subpath, payload = {}) => {
      const cleanSub = subpath.replace(/^\/+/, "")
      return sendLoopbackJson(
        method,
        config.chatsUrl
          ? `${config.chatsUrl.replace(/\/+$/, "")}${cleanSub ? `/${cleanSub}` : ""}`
          : undefined,
        {
          "x-oa-session-secret": config.sessionSecret,
          "x-oa-chats-secret": config.chatsSecret
        },
        payload
      )
    },
    fetchGitCredential: (payload = {}) =>
      sendLoopbackJson(
        "POST",
        config.gitCredentialUrl,
        { "x-oa-git-secret": config.gitCredentialSecret },
        payload
      ).pipe(
        Effect.flatMap((res) => {
          if (
            res.status >= 200 &&
            res.status < 300 &&
            typeof res.body === "object" &&
            res.body !== null
          ) {
            const rec = res.body as Record<string, unknown>
            const token =
              typeof rec["token"] === "string" && rec["token"].length > 0
                ? rec["token"]
                : typeof rec["password"] === "string"
                  ? rec["password"]
                  : ""
            const login =
              typeof rec["login"] === "string" && rec["login"].length > 0
                ? rec["login"]
                : typeof rec["username"] === "string" && rec["username"].length > 0
                  ? rec["username"]
                  : "x-access-token"
            if (token.length > 0) {
              return Effect.succeed({ token, login })
            }
          }
          return Effect.fail(
            new WebCloudSandboxError({
              code: "git_credential_unavailable",
              status: res.status,
              message: `Loopback git-credential broker returned HTTP ${res.status}`
            })
          )
        })
      )
  }
}

export const computeStructuredFileDiff = (input: {
  readonly filePath: string
  readonly toolName: "edit" | "write"
  readonly beforeText: string | null
  readonly afterText: string
}): WorkerFileDiff => {
  const splitFileLines = (raw: string): ReadonlyArray<string> => {
    if (raw.length === 0) return []
    const parts = raw.split(/\r?\n/)
    return parts.length > 1 && parts[parts.length - 1] === "" ? parts.slice(0, -1) : parts
  }
  const beforeLines = input.beforeText === null ? [] : splitFileLines(input.beforeText)
  const afterLines = splitFileLines(input.afterText)
  let prefix = 0
  const minLen = Math.min(beforeLines.length, afterLines.length)
  while (prefix < minLen && beforeLines[prefix] === afterLines[prefix]) {
    prefix += 1
  }
  let suffix = 0
  while (
    suffix < minLen - prefix &&
    beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1
  }
  const removedSlice = beforeLines.slice(prefix, beforeLines.length - suffix)
  const addedSlice = afterLines.slice(prefix, afterLines.length - suffix)
  const removedLines = input.beforeText === null ? 0 : removedSlice.length
  const addedLines = addedSlice.length
  const patchLines: Array<string> = [
    `--- a/${input.filePath}`,
    `+++ b/${input.filePath}`,
    `@@ -${prefix + 1},${removedLines} +${prefix + 1},${addedLines} @@`
  ]
  for (const r of removedSlice.slice(0, 60)) patchLines.push(`-${r}`)
  for (const a of addedSlice.slice(0, 60)) patchLines.push(`+${a}`)
  if (removedSlice.length > 60 || addedSlice.length > 60) {
    patchLines.push("... [diff truncated]")
  }
  const patch = patchLines.join("\n")
  return {
    filePath: input.filePath,
    toolName: input.toolName,
    addedLines,
    removedLines,
    summary: `${input.toolName} ${input.filePath} (+${addedLines}/-${removedLines})`,
    patch
  }
}
