// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone openagents-mcp HTTP/Effuse sync transport, #14322, #15136).
import { randomUUID } from "node:crypto"
import os from "node:os"
import path from "node:path"
import { Duration, Effect, ManagedRuntime, Option } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http"
import { isRecord, parseEnvFile, parseJsonSafe } from "../env-utils.ts"

export type EnvMap = Readonly<Record<string, string | undefined>>
export type FetchLike = typeof fetch

const mcpHttpRuntime = ManagedRuntime.make(FetchHttpClient.layer)

export interface McpHttpResponse {
  readonly ok: boolean
  readonly status: number
  readonly text: string
}

export const mcpHttpRequestEffect = (
  url: string,
  options: {
    readonly method: string
    readonly headers?: Readonly<Record<string, string>> | undefined
    readonly body?: string | undefined
    readonly timeoutMs?: number | undefined
    readonly signal?: AbortSignal | undefined
  }
): Effect.Effect<McpHttpResponse, Error, HttpClient.HttpClient> =>
  Effect.gen(function* () {
    const http = yield* HttpClient.HttpClient
    const upperMethod = options.method.toUpperCase()
    const method = (
      upperMethod === "GET" ||
      upperMethod === "POST" ||
      upperMethod === "PUT" ||
      upperMethod === "PATCH" ||
      upperMethod === "DELETE" ||
      upperMethod === "HEAD"
        ? upperMethod
        : "POST"
    ) as "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD"
    let req = HttpClientRequest.make(method)(url)
    for (const [k, v] of Object.entries(options.headers ?? {})) {
      req = HttpClientRequest.setHeader(req, k, v)
    }
    if (options.body !== undefined) {
      const ct =
        options.headers?.["content-type"] ?? options.headers?.["Content-Type"] ?? "application/json"
      req = HttpClientRequest.bodyText(req, options.body, ct)
    }

    const executeEffect: Effect.Effect<McpHttpResponse, Error> = Effect.gen(function* () {
      const res = yield* http.execute(req).pipe(
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.mapError((err) => (err instanceof Error ? err : new Error(String(err))))
      )
      const text = yield* res.text.pipe(
        Effect.mapError((err) => (err instanceof Error ? err : new Error(String(err))))
      )
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        text
      }
    })

    const withAbort: Effect.Effect<McpHttpResponse, Error> = options.signal
      ? Effect.raceFirst(
          executeEffect,
          Effect.callback<never, Error>((resume) => {
            const sig = options.signal!
            if (sig.aborted) {
              resume(
                Effect.fail(
                  sig.reason instanceof Error ? sig.reason : new Error("Request cancelled")
                )
              )
              return Effect.void
            }
            const onAbort = (): void => {
              resume(
                Effect.fail(
                  sig.reason instanceof Error ? sig.reason : new Error("Request cancelled")
                )
              )
            }
            sig.addEventListener("abort", onAbort, { once: true })
            return Effect.sync(() => {
              sig.removeEventListener("abort", onAbort)
            })
          })
        )
      : executeEffect

    if (options.timeoutMs !== undefined) {
      const timed = yield* withAbort.pipe(
        Effect.timeoutOption(Duration.millis(Math.max(1, options.timeoutMs)))
      )
      if (Option.isNone(timed)) {
        return yield* Effect.fail(new Error("Request timed out"))
      }
      return timed.value
    }
    return yield* withAbort
  })

export const mcpHttpRequest = (
  url: string,
  options: {
    readonly method: string
    readonly headers?: Readonly<Record<string, string>> | undefined
    readonly body?: string | undefined
    readonly timeoutMs?: number | undefined
    readonly signal?: AbortSignal | undefined
  }
): Promise<McpHttpResponse> => mcpHttpRuntime.runPromise(mcpHttpRequestEffect(url, options))

export interface McpConfig {
  readonly token: string
  readonly origin: string
  readonly syncUrl?: string | undefined
  /** @deprecated Compatibility alias for `syncUrl` */
  readonly convexUrl?: string | undefined
  readonly syncToken?: string | undefined
  readonly httpOnly?: boolean | undefined
}

export const resolveMcpConfig = (env: EnvMap = process.env): McpConfig => {
  const envFile = path.join(os.homedir(), ".openagents", "desktop-bridge", "bridge.env")
  const fileVars = parseEnvFile(envFile)
  const token = String(
    env["OA_DESKTOP_TOKEN"] || env["OA_API_TOKEN"] || fileVars["OA_DESKTOP_TOKEN"] || ""
  ).trim()
  const origin = String(
    env["OA_DESKTOP_ORIGIN"] ||
      env["OA_API_ORIGIN"] ||
      env["OA_API_URL"] ||
      fileVars["OA_DESKTOP_ORIGIN"] ||
      "https://openagents.com"
  )
    .trim()
    .replace(/\/+$/, "")
  const syncUrl = String(
    env["OA_CLOUD_SYNC_URL"] ||
      env["OA_CONVEX_URL"] ||
      env["CONVEX_URL"] ||
      fileVars["OA_CLOUD_SYNC_URL"] ||
      fileVars["OA_CONVEX_URL"] ||
      ""
  )
    .trim()
    .replace(/\/+$/, "")
  const syncToken = String(
    env["OA_CLOUD_SYNC_TOKEN"] ||
      env["OA_SYNC_TOKEN"] ||
      fileVars["OA_CLOUD_SYNC_TOKEN"] ||
      fileVars["OA_SYNC_TOKEN"] ||
      ""
  ).trim()
  const httpOnly = env["OA_MCP_HTTP_ONLY"] === "1" || env["OA_MCP_HTTP_ONLY"] === "true"
  return {
    token,
    origin,
    ...(syncUrl ? { syncUrl, convexUrl: syncUrl } : {}),
    ...(syncToken ? { syncToken } : {}),
    ...(httpOnly ? { httpOnly } : {})
  }
}

export interface McpSyncSession {
  readonly syncUrl: string
  /** @deprecated Compatibility alias for `syncUrl` */
  readonly convexUrl: string
  readonly token: string
  readonly expiresAtMs: number
}
export type McpConvexSession = McpSyncSession

const syncTokenCache = new Map<string, McpSyncSession>()

export const resolveMcpSyncSession = async (
  cfg: McpConfig | null | undefined,
  fetchImpl?: FetchLike | undefined
): Promise<McpSyncSession | null> => {
  if (!cfg || cfg.httpOnly) return null
  const explicitSyncUrl = (
    typeof cfg.syncUrl === "string" && cfg.syncUrl.trim().length > 0
      ? cfg.syncUrl
      : typeof cfg.convexUrl === "string"
        ? cfg.convexUrl
        : ""
  )
    .trim()
    .replace(/\/+$/, "")
  const explicitSyncToken = typeof cfg.syncToken === "string" ? cfg.syncToken.trim() : ""
  if (!explicitSyncUrl && !explicitSyncToken) return null

  if (explicitSyncToken) {
    const resolvedUrl = explicitSyncUrl || cfg.origin || "https://openagents.com"
    return {
      syncUrl: resolvedUrl,
      convexUrl: resolvedUrl,
      token: explicitSyncToken,
      expiresAtMs: Number.MAX_SAFE_INTEGER
    }
  }

  if (!cfg.token || !cfg.origin) return null
  const cacheKey = `${cfg.origin}|${cfg.token.slice(0, 24)}|${explicitSyncUrl}`
  const cached = syncTokenCache.get(cacheKey)
  if (cached && Date.now() < cached.expiresAtMs - 60_000) {
    return cached
  }
  try {
    let ok = false
    let bodyRaw: unknown = null
    if (fetchImpl) {
      const res = await fetchImpl(`${cfg.origin}/api/auth/sync-token`, {
        method: "POST",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${cfg.token}`
        }
      })
      ok = res.ok
      if (ok) {
        const parsed = parseJsonSafe(await res.text())
        bodyRaw = parsed.ok ? parsed.value : null
      }
    } else {
      const res = await mcpHttpRequest(`${cfg.origin}/api/auth/sync-token`, {
        method: "POST",
        headers: {
          accept: "application/json",
          authorization: `Bearer ${cfg.token}`
        }
      })
      ok = res.ok
      if (ok) {
        const parsed = parseJsonSafe(res.text)
        bodyRaw = parsed.ok ? parsed.value : null
      }
    }
    if (!ok) return null
    const body = isRecord(bodyRaw) ? bodyRaw : null
    const jwt = body && typeof body["token"] === "string" ? body["token"].trim() : ""
    const explicitlyDisabled =
      body !== null &&
      (("syncUrl" in body && body["syncUrl"] === null) ||
        ("effuseUrl" in body && body["effuseUrl"] === null) ||
        ("convexUrl" in body &&
          body["convexUrl"] === null &&
          typeof body["syncUrl"] !== "string" &&
          typeof body["effuseUrl"] !== "string"))
    if (explicitlyDisabled) return null
    const url = (
      explicitSyncUrl ||
      (body && typeof body["syncUrl"] === "string" ? body["syncUrl"].trim() : "") ||
      (body && typeof body["effuseUrl"] === "string" ? body["effuseUrl"].trim() : "") ||
      (body && typeof body["convexUrl"] === "string" ? body["convexUrl"].trim() : "") ||
      cfg.origin
    ).replace(/\/+$/, "")
    if (!jwt || !url) return null
    const session: McpSyncSession = {
      syncUrl: url,
      convexUrl: url,
      token: jwt,
      expiresAtMs:
        body && typeof body["expiresAtMs"] === "number"
          ? body["expiresAtMs"]
          : Date.now() + 9 * 60_000
    }
    syncTokenCache.set(cacheKey, session)
    return session
  } catch {
    return null
  }
}

export const resolveMcpConvexSession = resolveMcpSyncSession

export const combineAbortSignals = (
  parentSignal: AbortSignal | undefined,
  timeoutMs: number
): { readonly signal: AbortSignal; readonly cleanup: () => void } => {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(new Error("Request timed out")), timeoutMs)
  const onParentAbort = (): void => ctrl.abort(parentSignal?.reason ?? new Error("Cancelled"))
  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort()
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true })
    }
  }
  return {
    signal: ctrl.signal,
    cleanup: () => {
      clearTimeout(timer)
      if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort)
    }
  }
}

export type SyncRequestResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly status: number; readonly error: string }
export type ConvexRequestResult = SyncRequestResult

export const effuseSyncHttpRequest = async (
  session: McpSyncSession,
  endpoint: "query" | "mutate" | "mutation",
  fnPath: string,
  args: Readonly<Record<string, unknown>> = {},
  timeoutMs = 30_000,
  parentSignal?: AbortSignal | undefined
): Promise<SyncRequestResult> => {
  const cleanArgs: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args ?? {})) {
    if (v !== undefined) cleanArgs[k] = v
  }
  const baseUrl = (session.syncUrl || session.convexUrl || "https://openagents.com").replace(
    /\/+$/,
    ""
  )
  const isMutate = endpoint === "mutate" || endpoint === "mutation"
  const route = isMutate ? "mutate" : "query"
  const res = await mcpHttpRequest(`${baseUrl}/api/sync/${route}`, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      authorization: `Bearer ${session.token}`,
      ...(isMutate ? { "Idempotency-Key": randomUUID() } : {})
    },
    body: JSON.stringify({ path: fnPath, args: cleanArgs }),
    timeoutMs,
    signal: parentSignal
  })
  const parsed = parseJsonSafe(res.text)
  const doc = parsed.ok && isRecord(parsed.value) ? parsed.value : null
  if (res.ok && doc) {
    if (doc["status"] === "success") {
      return { ok: true, value: doc["value"] }
    }
    if (doc["status"] !== "error" && "data" in doc) {
      return { ok: true, value: doc["data"] }
    }
  }
  return {
    ok: false,
    status: res.status,
    error:
      (doc && typeof doc["errorMessage"] === "string" && doc["errorMessage"]) ||
      (doc && typeof doc["message"] === "string" && doc["message"]) ||
      res.text ||
      `HTTP ${res.status}`
  }
}

export const convexHttpRequest = effuseSyncHttpRequest

export const mapSyncConvToMcp = (docRaw: unknown): Record<string, unknown> => {
  const doc = isRecord(docRaw) ? docRaw : {}
  return {
    id: doc["externalId"],
    title: doc["title"],
    pinned: Boolean(doc["pinned"]),
    archived: Boolean(doc["archived"]),
    workspace: typeof doc["workspace"] === "string" ? doc["workspace"] : "",
    lastEventSeq: typeof doc["lastEventSeq"] === "number" ? doc["lastEventSeq"] : 0,
    activeTurnId: doc["activeTurnId"] ?? null,
    updatedAtMs: doc["updatedMs"]
  }
}
export const mapConvexConvToMcp = mapSyncConvToMcp

export const mapSyncEventToMcp = (evRaw: unknown): Record<string, unknown> => {
  const ev = isRecord(evRaw) ? evRaw : {}
  return {
    id: ev["sequence"],
    eventId: ev["sequence"],
    turn: ev["turnId"],
    kind: ev["kind"],
    text: typeof ev["text"] === "string" ? ev["text"] : "",
    toolName: typeof ev["toolName"] === "string" ? ev["toolName"] : "",
    toolArgs: typeof ev["toolArgs"] === "string" ? ev["toolArgs"] : "",
    failed: Boolean(ev["failed"]),
    createdAtMs: ev["createdMs"]
  }
}
export const mapConvexEventToMcp = mapSyncEventToMcp

export const mapSyncHostSummaryToMcp = (sRaw: unknown): Record<string, unknown> => {
  const s = isRecord(sRaw) ? sRaw : {}
  const host = isRecord(s["host"]) ? s["host"] : s
  const grants = Array.isArray(s["activeGrants"]) ? s["activeGrants"] : []
  return {
    id: host["hostId"],
    label: host["label"],
    hostname: host["hostname"],
    platform: host["platform"],
    arch: host["arch"],
    epoch: host["epoch"],
    online: Boolean(s["online"]),
    workspaceRoots: Array.isArray(host["workspaceRoots"]) ? host["workspaceRoots"] : [],
    activeGrants: grants.filter(isRecord).map((g) => ({
      id: g["grantId"],
      epoch: g["epoch"],
      rights: Array.isArray(g["rights"]) ? g["rights"] : [],
      workspaceRoots: Array.isArray(g["workspaceRoots"]) ? g["workspaceRoots"] : [],
      expiresAtMs: g["expiresMs"]
    }))
  }
}
export const mapConvexHostSummaryToMcp = mapSyncHostSummaryToMcp

export interface ApiRequestResult {
  readonly ok: boolean
  readonly status: number
  readonly body: Record<string, unknown>
}

export const apiRequest = async (
  cfg: McpConfig,
  method: string,
  pathname: string,
  body?: unknown,
  timeoutMs = 190_000,
  parentSignal?: AbortSignal | undefined
): Promise<ApiRequestResult> => {
  if (!cfg.token) {
    throw new Error(
      "Missing OpenAgents bearer token. Set OA_DESKTOP_TOKEN or create ~/.openagents/desktop-bridge/bridge.env."
    )
  }
  const res = await mcpHttpRequest(`${cfg.origin}${pathname}`, {
    method,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${cfg.token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    timeoutMs,
    signal: parentSignal
  })
  const parsed = parseJsonSafe(res.text)
  const decoded = parsed.ok && isRecord(parsed.value) ? parsed.value : { raw: res.text }
  return { ok: res.ok, status: res.status, body: decoded }
}

export interface SummarizedMcpEvents {
  readonly completed: boolean
  readonly failed: boolean
  readonly assistantText: string
  readonly toolCalls: ReadonlyArray<Record<string, unknown>>
  readonly eventCount: number
}

export const summarizeEvents = (eventsRaw: ReadonlyArray<unknown>): SummarizedMcpEvents => {
  let latestAssistant = ""
  const toolCalls: Array<Record<string, unknown>> = []
  let completed = false
  let failed = false
  const events = Array.isArray(eventsRaw) ? eventsRaw : []
  for (const evRaw of events) {
    if (!isRecord(evRaw)) continue
    const kind = typeof evRaw["kind"] === "string" ? evRaw["kind"] : ""
    if (kind === "text_delta" || kind === "assistant_text") {
      latestAssistant += String(evRaw["text"] ?? "")
    } else if (kind === "tool_result") {
      toolCalls.push({
        tool: evRaw["toolName"] || evRaw["tool_name"] || "Bash",
        args: String(evRaw["toolArgs"] || evRaw["tool_args"] || "").slice(0, 200),
        failed: Boolean(evRaw["failed"]),
        outputHead: String(evRaw["text"] ?? "").slice(0, 400)
      })
    } else if (kind === "completed") {
      completed = true
      if (evRaw["text"] && !latestAssistant) latestAssistant = String(evRaw["text"])
    } else if (kind === "failed" || kind === "cancelled") {
      failed = true
      if (evRaw["text"] && !latestAssistant) latestAssistant = String(evRaw["text"])
    }
  }
  return {
    completed,
    failed,
    assistantText: latestAssistant.trim(),
    toolCalls,
    eventCount: events.length
  }
}

export const sleepAbortable = (ms: number, signal?: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error("Request cancelled"))
      return
    }
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(signal?.reason instanceof Error ? signal.reason : new Error("Request cancelled"))
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    if (signal) signal.addEventListener("abort", onAbort, { once: true })
  })
