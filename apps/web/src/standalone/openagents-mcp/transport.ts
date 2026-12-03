// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone openagents-mcp HTTP/Convex transport, #14322).
import os from "node:os"
import path from "node:path"
import { isRecord, parseEnvFile, parseJsonSafe } from "../env-utils.ts"

export type EnvMap = Readonly<Record<string, string | undefined>>
export type FetchLike = typeof fetch

export interface McpConfig {
  readonly token: string
  readonly origin: string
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
      fileVars["OA_DESKTOP_ORIGIN"] ||
      "https://openagents.com"
  )
    .trim()
    .replace(/\/+$/, "")
  const convexUrl = String(
    env["OA_CONVEX_URL"] || env["CONVEX_URL"] || fileVars["OA_CONVEX_URL"] || ""
  )
    .trim()
    .replace(/\/+$/, "")
  const syncToken = String(env["OA_SYNC_TOKEN"] || fileVars["OA_SYNC_TOKEN"] || "").trim()
  const httpOnly = env["OA_MCP_HTTP_ONLY"] === "1" || env["OA_MCP_HTTP_ONLY"] === "true"
  return {
    token,
    origin,
    ...(convexUrl ? { convexUrl } : {}),
    ...(syncToken ? { syncToken } : {}),
    ...(httpOnly ? { httpOnly } : {})
  }
}

export interface McpConvexSession {
  readonly convexUrl: string
  readonly token: string
  readonly expiresAtMs: number
}

const syncTokenCache = new Map<string, McpConvexSession>()

export const resolveMcpConvexSession = async (
  cfg: McpConfig | null | undefined,
  fetchImpl: FetchLike = fetch
): Promise<McpConvexSession | null> => {
  if (!cfg || cfg.httpOnly) return null
  const explicitConvexUrl =
    typeof cfg.convexUrl === "string" ? cfg.convexUrl.trim().replace(/\/+$/, "") : ""
  const explicitSyncToken = typeof cfg.syncToken === "string" ? cfg.syncToken.trim() : ""
  if (!explicitConvexUrl && !explicitSyncToken) return null

  if (explicitConvexUrl && explicitSyncToken) {
    return {
      convexUrl: explicitConvexUrl,
      token: explicitSyncToken,
      expiresAtMs: Number.MAX_SAFE_INTEGER
    }
  }

  if (!cfg.token || !cfg.origin) return null
  const cacheKey = `${cfg.origin}|${cfg.token.slice(0, 24)}|${explicitConvexUrl}`
  const cached = syncTokenCache.get(cacheKey)
  if (cached && Date.now() < cached.expiresAtMs - 60_000) {
    return cached
  }
  try {
    const res = await fetchImpl(`${cfg.origin}/api/auth/sync-token`, {
      method: "POST",
      headers: {
        accept: "application/json",
        authorization: `Bearer ${cfg.token}`
      }
    })
    if (!res.ok) return null
    const bodyRaw: unknown = await res.json().catch(() => null)
    const body = isRecord(bodyRaw) ? bodyRaw : null
    const jwt = body && typeof body["token"] === "string" ? body["token"].trim() : ""
    const url = (
      explicitConvexUrl ||
      (body && typeof body["convexUrl"] === "string" ? body["convexUrl"].trim() : "")
    ).replace(/\/+$/, "")
    if (!jwt || !url) return null
    const session: McpConvexSession = {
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

export type ConvexRequestResult =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly status: number; readonly error: string }

export const convexHttpRequest = async (
  session: McpConvexSession,
  endpoint: string,
  fnPath: string,
  args: Readonly<Record<string, unknown>> = {},
  timeoutMs = 30_000,
  parentSignal?: AbortSignal | undefined
): Promise<ConvexRequestResult> => {
  const cleanArgs: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args ?? {})) {
    if (v !== undefined) cleanArgs[k] = v
  }
  const { signal, cleanup } = combineAbortSignals(parentSignal, timeoutMs)
  try {
    const res = await fetch(`${session.convexUrl}/api/${endpoint}`, {
      method: "POST",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        authorization: `Bearer ${session.token}`
      },
      body: JSON.stringify({ path: fnPath, args: cleanArgs, format: "json" }),
      signal
    })
    const text = await res.text()
    const parsed = parseJsonSafe(text)
    const doc = parsed.ok && isRecord(parsed.value) ? parsed.value : null
    if (res.ok && doc && doc["status"] === "success") {
      return { ok: true, value: doc["value"] }
    }
    return {
      ok: false,
      status: res.status,
      error:
        (doc && typeof doc["errorMessage"] === "string" && doc["errorMessage"]) ||
        text ||
        `HTTP ${res.status}`
    }
  } finally {
    cleanup()
  }
}

export const mapConvexConvToMcp = (docRaw: unknown): Record<string, unknown> => {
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

export const mapConvexEventToMcp = (evRaw: unknown): Record<string, unknown> => {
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

export const mapConvexHostSummaryToMcp = (sRaw: unknown): Record<string, unknown> => {
  const s = isRecord(sRaw) ? sRaw : {}
  const host = isRecord(s["host"]) ? s["host"] : {}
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
  const { signal, cleanup } = combineAbortSignals(parentSignal, timeoutMs)
  try {
    const res = await fetch(`${cfg.origin}${pathname}`, {
      method,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${cfg.token}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {})
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal
    })
    const text = await res.text()
    const parsed = parseJsonSafe(text)
    const decoded = parsed.ok && isRecord(parsed.value) ? parsed.value : { raw: text }
    return { ok: res.ok, status: res.status, body: decoded }
  } finally {
    cleanup()
  }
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
