// Firm reason: 6 (Approved apps/web strict TypeScript source for standalone oa-desktop Convex/HTTP transport, #14322).
import fs from "node:fs"
import { createRequire } from "node:module"
import os from "node:os"
import path from "node:path"
import { isRecord, parseEnvFile, parseJsonSafe } from "../env-utils.ts"

const DEFAULT_ISSUER = "https://openagents.com"
const TERMINAL_EXEC_STATUSES = new Set(["completed", "failed", "refused", "timeout"])

export type EnvMap = Readonly<Record<string, string | undefined>>
export type FetchLike = typeof fetch

export interface ActingAsIdentity {
  readonly subject: string
  readonly issuer: string
  readonly tokenIdentifier: string
  readonly sid: string
  readonly trust: string
}

export const buildActingAsIdentity = (
  accountId: string,
  issuer: string = DEFAULT_ISSUER
): ActingAsIdentity => {
  const cleanIssuer = String(issuer || DEFAULT_ISSUER).trim().replace(/\/+$/, "") || DEFAULT_ISSUER
  return {
    subject: accountId,
    issuer: cleanIssuer,
    tokenIdentifier: `${cleanIssuer}|${accountId}`,
    sid: "",
    trust: "L1"
  }
}

export interface ConvexAuthInput {
  readonly adminKey?: string | undefined
  readonly syncToken?: string | undefined
  readonly accountId?: string | undefined
}

export const buildConvexAuthHeader = ({
  adminKey,
  syncToken,
  accountId
}: ConvexAuthInput): string | undefined => {
  if (adminKey) {
    if (accountId) {
      const encoded = Buffer.from(
        JSON.stringify(buildActingAsIdentity(accountId)),
        "utf8"
      ).toString("base64")
      return `Convex ${adminKey}:${encoded}`
    }
    return `Convex ${adminKey}`
  }
  if (syncToken) {
    return `Bearer ${syncToken}`
  }
  return undefined
}

export interface HttpDesktopTransport {
  readonly mode: "sandbox" | "direct"
  readonly baseUrl: string
  readonly headers: Readonly<Record<string, string>>
  readonly hostsPath: string
  readonly execPath: string
  readonly accountId?: string | undefined
}

export interface ConvexDesktopTransport {
  readonly mode: "convex"
  readonly convexUrl: string
  readonly adminKey: string
  readonly syncToken: string
  readonly accountId: string
  readonly httpFallback: HttpDesktopTransport | null
}

export type DesktopTransport = HttpDesktopTransport | ConvexDesktopTransport

export interface ReadDesktopTransportOptions {
  readonly env?: EnvMap | undefined
  readonly envFile?: string | undefined
  readonly httpOnly?: boolean | undefined
}

export const readTransport = (opts: ReadDesktopTransportOptions = {}): DesktopTransport => {
  const env: EnvMap = opts.env ?? process.env
  const httpOnly = Boolean(opts.httpOnly || env["OA_DESKTOP_HTTP_ONLY"] === "1")

  const directBaseUrl = (env["OA_SANDBOX_BASE_URL"] ?? "").trim().replace(/\/+$/, "")
  const directSecret = (env["OA_SANDBOX_SESSION_SECRET"] ?? "").trim()
  if (directBaseUrl && directSecret) {
    return {
      mode: "sandbox",
      baseUrl: directBaseUrl,
      headers: { "x-oa-session-secret": directSecret },
      hostsPath: "/local/desktop/hosts",
      execPath: "/local/desktop/exec"
    }
  }

  const authPath = (env["OA_DESKTOP_AUTH_FILE"] ?? "").trim()
  if (authPath) {
    const parsed = parseJsonSafe(fs.readFileSync(authPath, "utf8"))
    if (
      !parsed.ok ||
      !isRecord(parsed.value) ||
      typeof parsed.value["baseUrl"] !== "string" ||
      typeof parsed.value["secret"] !== "string"
    ) {
      throw new Error("Invalid OA_DESKTOP_AUTH_FILE payload.")
    }
    return {
      mode: "sandbox",
      baseUrl: parsed.value["baseUrl"].replace(/\/+$/, ""),
      headers: { "x-oa-session-secret": parsed.value["secret"] },
      hostsPath: "/local/desktop/hosts",
      execPath: "/local/desktop/exec"
    }
  }

  const envFile =
    opts.envFile ?? path.join(os.homedir(), ".openagents", "desktop-bridge", "bridge.env")
  const fileVars = parseEnvFile(envFile)

  const origin = (
    env["OA_DESKTOP_ORIGIN"] ||
    env["OA_CONTROL_PLANE_ORIGIN"] ||
    fileVars["OA_DESKTOP_ORIGIN"] ||
    fileVars["OA_CONTROL_PLANE_ORIGIN"] ||
    "https://openagents.com"
  )
    .trim()
    .replace(/\/+$/, "")
  const desktopToken = (env["OA_DESKTOP_TOKEN"] || fileVars["OA_DESKTOP_TOKEN"] || "").trim()
  const bridgeToken = (env["OA_SANDBOX_BRIDGE_TOKEN"] ?? "").trim()
  const accountId = (env["OA_ACCOUNT_ID"] || fileVars["OA_ACCOUNT_ID"] || "").trim()

  const convexUrl = (
    env["CONVEX_URL"] ||
    env["OA_CONVEX_URL"] ||
    fileVars["CONVEX_URL"] ||
    fileVars["OA_CONVEX_URL"] ||
    ""
  )
    .trim()
    .replace(/\/+$/, "")
  const adminKey = (env["CONVEX_DEPLOY_KEY"] || fileVars["CONVEX_DEPLOY_KEY"] || "").trim()
  const syncToken = (env["OA_SYNC_TOKEN"] || fileVars["OA_SYNC_TOKEN"] || "").trim()

  const httpFallback: HttpDesktopTransport | null =
    desktopToken || bridgeToken
      ? {
          mode: "direct",
          baseUrl: origin,
          headers: desktopToken
            ? { authorization: `Bearer ${desktopToken}` }
            : { "x-oa-sandbox-token": bridgeToken },
          hostsPath: desktopToken
            ? "/api/desktop/hosts"
            : `/api/internal/desktop/hosts?accountId=${encodeURIComponent(accountId)}`,
          execPath: "/api/internal/desktop/exec",
          accountId
        }
      : null

  if (!httpOnly && convexUrl && (syncToken || (adminKey && accountId))) {
    return {
      mode: "convex",
      convexUrl,
      adminKey,
      syncToken,
      accountId,
      httpFallback
    }
  }

  if (httpFallback) {
    return httpFallback
  }

  throw new Error(
    "No OpenAgents desktop credentials found. Set CONVEX_URL + OA_SYNC_TOKEN (or CONVEX_DEPLOY_KEY + OA_ACCOUNT_ID), OA_DESKTOP_TOKEN, or create ~/.openagents/desktop-bridge/bridge.env (or run inside an OpenAgents Cloud Sandbox)."
  )
}

export interface DesktopHttpResponse {
  readonly status: number
  readonly ok: boolean
  readonly body: Record<string, unknown>
}

export const requestJson = async (
  transport: Pick<HttpDesktopTransport, "baseUrl" | "headers">,
  method: string,
  pathname: string,
  body?: unknown,
  fetchImpl: FetchLike = fetch
): Promise<DesktopHttpResponse> => {
  const res = await fetchImpl(`${transport.baseUrl}${pathname}`, {
    method,
    headers: {
      accept: "application/json",
      ...transport.headers,
      ...(body !== undefined ? { "content-type": "application/json" } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  })
  const text = await res.text()
  const parsed = parseJsonSafe(text)
  const decoded =
    parsed.ok && isRecord(parsed.value) ? parsed.value : { error: text || `HTTP ${res.status}` }
  return { status: res.status, ok: res.ok, body: decoded }
}

export type ConvexHttpResult =
  | { readonly ok: true; readonly status: 200; readonly value: unknown }
  | {
      readonly ok: false
      readonly status: number
      readonly code: string | undefined
      readonly error: string
    }

export const convexHttpCall = async (
  transport: Pick<ConvexDesktopTransport, "convexUrl" | "adminKey" | "syncToken" | "accountId">,
  endpoint: string,
  fnPath: string,
  args: Readonly<Record<string, unknown>> = {},
  fetchImpl: FetchLike = fetch
): Promise<ConvexHttpResult> => {
  const authHeader = buildConvexAuthHeader(transport)
  const cleanArgs: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(args ?? {})) {
    if (v !== undefined) cleanArgs[k] = v
  }
  const res = await fetchImpl(`${transport.convexUrl}/api/${endpoint}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      ...(authHeader ? { authorization: authHeader } : {})
    },
    body: JSON.stringify({ path: fnPath, args: cleanArgs, format: "json" })
  })
  const text = await res.text()
  const parsed = parseJsonSafe(text)
  const doc = parsed.ok && isRecord(parsed.value) ? parsed.value : null
  if (res.ok && doc && doc["status"] === "success") {
    return { ok: true, status: 200, value: doc["value"] }
  }
  const errorData = doc && isRecord(doc["errorData"]) ? doc["errorData"] : null
  const code = errorData && typeof errorData["code"] === "string" ? errorData["code"] : undefined
  const errorMessage =
    (errorData && typeof errorData["reason"] === "string" && errorData["reason"]) ||
    (doc && typeof doc["errorMessage"] === "string" && doc["errorMessage"]) ||
    text ||
    `HTTP ${res.status}`
  return {
    ok: false,
    status: code === "not_found" ? 404 : code === "offline" ? 503 : code ? 403 : res.status,
    code,
    error: errorMessage
  }
}

export interface CliHostGrant {
  readonly id: string
  readonly hostId: string
  readonly epoch: number
  readonly rights: ReadonlyArray<string>
  readonly workspaceRoots: ReadonlyArray<string>
  readonly issuedAtMs: number
  readonly expiresAtMs: number
}

export interface CliHostSummary {
  readonly id: string
  readonly label: string
  readonly hostname: string
  readonly platform: string
  readonly arch: string
  readonly generation: number
  readonly epoch: number
  readonly online: boolean
  readonly lastSeenMs: number
  readonly workspaceRoots: ReadonlyArray<string>
  readonly capabilities: ReadonlyArray<string>
  readonly activeGrants: ReadonlyArray<CliHostGrant>
}

export const mapConvexSummariesToCliHosts = (summaries: unknown): ReadonlyArray<CliHostSummary> =>
  (Array.isArray(summaries) ? summaries : []).filter(isRecord).map((s) => {
    const host = isRecord(s["host"]) ? s["host"] : {}
    const grantsRaw = Array.isArray(s["activeGrants"]) ? s["activeGrants"] : []
    return {
      id: String(host["hostId"] ?? ""),
      label: String(host["label"] ?? ""),
      hostname: String(host["hostname"] ?? ""),
      platform: String(host["platform"] ?? ""),
      arch: String(host["arch"] ?? ""),
      generation: typeof host["generation"] === "number" ? host["generation"] : 0,
      epoch: typeof host["epoch"] === "number" ? host["epoch"] : 0,
      online: Boolean(s["online"]),
      lastSeenMs: typeof host["lastSeenMs"] === "number" ? host["lastSeenMs"] : 0,
      workspaceRoots: Array.isArray(host["workspaceRoots"])
        ? host["workspaceRoots"].map(String)
        : [],
      capabilities: Array.isArray(host["capabilities"]) ? host["capabilities"].map(String) : [],
      activeGrants: grantsRaw.filter(isRecord).map((g) => ({
        id: String(g["grantId"] ?? ""),
        hostId: String(g["hostId"] ?? ""),
        epoch: typeof g["epoch"] === "number" ? g["epoch"] : 0,
        rights: Array.isArray(g["rights"]) ? g["rights"].map(String) : [],
        workspaceRoots: Array.isArray(g["workspaceRoots"])
          ? g["workspaceRoots"].map(String)
          : [],
        issuedAtMs: typeof g["issuedMs"] === "number" ? g["issuedMs"] : 0,
        expiresAtMs: typeof g["expiresMs"] === "number" ? g["expiresMs"] : 0
      }))
    }
  })

export type SelectHostResult =
  | { readonly ok: true; readonly host: CliHostSummary }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly error: string }

export const selectHost = (
  hosts: ReadonlyArray<CliHostSummary>,
  selectorRaw?: string | undefined
): SelectHostResult => {
  const selector = String(selectorRaw ?? "").trim()
  if (!selector) {
    const preferred = hosts.find(
      (h) =>
        h.online &&
        h.activeGrants.some((g) => g.rights.includes("terminal") || g.rights.includes("operate"))
    )
    if (preferred) return { ok: true, host: preferred }
    const anyOnline = hosts.find((h) => h.online)
    if (anyOnline) return { ok: true, host: anyOnline }
    return { ok: false, status: 503, code: "offline", error: "No online desktop hosts found." }
  }
  const lower = selector.toLowerCase()
  const exactId = hosts.find((h) => h.id === selector)
  if (exactId) return { ok: true, host: exactId }
  const exactName = hosts.filter(
    (h) =>
      String(h.label || "").toLowerCase() === lower ||
      String(h.hostname || "").toLowerCase() === lower
  )
  if (exactName.length === 1 && exactName[0]) return { ok: true, host: exactName[0] }
  const prefix = hosts.filter((h) => String(h.id || "").toLowerCase().startsWith(lower))
  if (prefix.length === 1 && prefix[0]) return { ok: true, host: prefix[0] }
  const sub = hosts.filter(
    (h) =>
      String(h.label || "").toLowerCase().includes(lower) ||
      String(h.hostname || "").toLowerCase().includes(lower)
  )
  if (sub.length === 1 && sub[0]) return { ok: true, host: sub[0] }
  if (exactName.length > 1 || prefix.length > 1 || sub.length > 1) {
    return {
      ok: false,
      status: 400,
      code: "malformed",
      error: `Ambiguous desktop host selector "${selector}".`
    }
  }
  return {
    ok: false,
    status: 404,
    code: "not_found",
    error: `Desktop host "${selector}" not found.`
  }
}

export interface ConvexWsClientLike {
  setAdminAuth?: ((token: string, actingAsIdentity?: ActingAsIdentity) => void) | undefined
  setAuth: (fetchToken: () => Promise<string | null | undefined>) => void
  onUpdate: (
    query: unknown,
    args: Readonly<Record<string, unknown>>,
    callback: (result: unknown) => void,
    onError?: (err: Error) => void
  ) => (() => void) | { unsubscribe: () => void }
  close: () => Promise<void>
}

export type ConvexWsClientCtor = new (
  address: string,
  options?: Readonly<Record<string, unknown>>
) => ConvexWsClientLike

interface LoadedConvexRuntime {
  readonly ConvexClient: ConvexWsClientCtor
  readonly makeFunctionReference: (name: string) => unknown
}

const tryLoadConvexBrowser = (): LoadedConvexRuntime | null => {
  const anchors = [
    path.join(process.cwd(), "__oa_resolver__.cjs"),
    process.argv[1] ? path.resolve(process.argv[1]) : ""
  ].filter(Boolean)

  const modulePairs: ReadonlyArray<readonly [string, string]> = [
    ["convex/browser", "convex/server"],
    [
      "/opt/openagents-bridge/node_modules/convex/dist/cjs/browser/index-node.js",
      "/opt/openagents-bridge/node_modules/convex/dist/cjs/server/index.js"
    ]
  ]

  for (const anchor of anchors) {
    let req: NodeJS.Require
    try {
      req = createRequire(anchor)
    } catch {
      continue
    }
    const loadDyn = req as (id: string) => unknown
    for (const [browserSpec, serverSpec] of modulePairs) {
      try {
        const browserMod = loadDyn(browserSpec)
        const serverMod = loadDyn(serverSpec)
        if (
          isRecord(browserMod) &&
          typeof browserMod["ConvexClient"] === "function" &&
          isRecord(serverMod) &&
          typeof serverMod["makeFunctionReference"] === "function"
        ) {
          return {
            ConvexClient: browserMod["ConvexClient"] as ConvexWsClientCtor,
            makeFunctionReference: serverMod["makeFunctionReference"] as (name: string) => unknown
          }
        }
      } catch {
        // try next pair
      }
    }
  }
  return null
}

export interface WatchExecReactiveInput {
  readonly transport: ConvexDesktopTransport
  readonly execId: string
  readonly timeoutMs: number
  readonly fetchImpl?: FetchLike | undefined
  readonly createWsClientImpl?:
    | ((url: string, options: Readonly<Record<string, unknown>>) => ConvexWsClientLike)
    | null
    | undefined
  readonly makeFunctionRefImpl?: ((name: string) => unknown) | null | undefined
}

export type WatchExecReactiveResult =
  | { readonly ok: false; readonly unavailable: true; readonly error: string }
  | {
      readonly ok: boolean
      readonly unavailable?: false | undefined
      readonly status: number
      readonly body: Record<string, unknown>
    }

export const watchExecReactive = async ({
  transport,
  execId,
  timeoutMs,
  fetchImpl = fetch,
  createWsClientImpl = null,
  makeFunctionRefImpl = null
}: WatchExecReactiveInput): Promise<WatchExecReactiveResult> => {
  let ConvexClientCtor: ConvexWsClientCtor | null = null
  let makeFnRef: ((name: string) => unknown) | null = makeFunctionRefImpl
  if (!createWsClientImpl || !makeFnRef) {
    const loaded = tryLoadConvexBrowser()
    if (!loaded) {
      return { ok: false, unavailable: true, error: "convex/browser runtime not installed" }
    }
    ConvexClientCtor = loaded.ConvexClient
    makeFnRef = makeFnRef ?? loaded.makeFunctionReference
  }

  const wsCtor = typeof globalThis.WebSocket === "function" ? globalThis.WebSocket : undefined
  const clientOptions: Readonly<Record<string, unknown>> = {
    skipConvexDeploymentUrlCheck: true,
    unsavedChangesWarning: false,
    logger: false,
    ...(wsCtor ? { webSocketConstructor: wsCtor } : {})
  }
  const wsClient: ConvexWsClientLike = createWsClientImpl
    ? createWsClientImpl(transport.convexUrl, clientOptions)
    : new (ConvexClientCtor as ConvexWsClientCtor)(transport.convexUrl, clientOptions)

  if (transport.adminKey && typeof wsClient.setAdminAuth === "function") {
    wsClient.setAdminAuth(
      transport.adminKey,
      transport.accountId ? buildActingAsIdentity(transport.accountId) : undefined
    )
  } else if (transport.syncToken) {
    wsClient.setAuth(async () => transport.syncToken)
  }

  const cleanupHolder: { unsub: (() => void) | null; timer: ReturnType<typeof setTimeout> | null } = {
    unsub: null,
    timer: null
  }
  try {
    const doc = await new Promise<Record<string, unknown>>((resolve, reject) => {
      let settled = false
      const finish = (fn: () => void): void => {
        if (settled) return
        settled = true
        if (cleanupHolder.timer) clearTimeout(cleanupHolder.timer)
        fn()
      }
      cleanupHolder.timer = setTimeout(() => {
        finish(() =>
          reject(new Error(`Timed out waiting for desktop exec "${execId}" after ${timeoutMs}ms`))
        )
      }, Math.max(100, timeoutMs))

      const rawUnsub = wsClient.onUpdate(
        (makeFnRef as (name: string) => unknown)("desktop:watchExec"),
        { execId },
        (result) => {
          if (
            isRecord(result) &&
            typeof result["status"] === "string" &&
            TERMINAL_EXEC_STATUSES.has(result["status"])
          ) {
            finish(() => resolve(result))
          }
        },
        (err) => {
          finish(() => reject(err instanceof Error ? err : new Error(String(err))))
        }
      )
      cleanupHolder.unsub = typeof rawUnsub === "function" ? rawUnsub : () => rawUnsub.unsubscribe()
    })

    let stdout = typeof doc["stdout"] === "string" ? doc["stdout"] : ""
    let stderr = typeof doc["stderr"] === "string" ? doc["stderr"] : ""
    const stdoutStorageId = doc["stdoutStorageId"]
    if (typeof stdoutStorageId === "string" && stdoutStorageId.length > 0) {
      const urlRes = await convexHttpCall(
        transport,
        "query",
        "events:getBlobUrl",
        { storageId: stdoutStorageId },
        fetchImpl
      )
      if (urlRes.ok && typeof urlRes.value === "string" && urlRes.value.length > 0) {
        const resolvedUrl =
          urlRes.value.startsWith("http://") || urlRes.value.startsWith("https://")
            ? urlRes.value
            : `${transport.convexUrl}${urlRes.value.startsWith("/") ? "" : "/"}${urlRes.value}`
        const blobRes = await fetchImpl(resolvedUrl)
        if (blobRes.ok) {
          const text = await blobRes.text()
          const parsed = parseJsonSafe(text)
          if (
            parsed.ok &&
            isRecord(parsed.value) &&
            (typeof parsed.value["stdout"] === "string" ||
              typeof parsed.value["stderr"] === "string")
          ) {
            stdout = typeof parsed.value["stdout"] === "string" ? parsed.value["stdout"] : stdout
            stderr = typeof parsed.value["stderr"] === "string" ? parsed.value["stderr"] : stderr
          } else {
            stdout = text
          }
        }
      }
    }

    const statusStr = String(doc["status"] ?? "failed")
    return {
      ok: statusStr === "completed",
      status: statusStr === "refused" ? 403 : statusStr === "timeout" ? 504 : 200,
      body: {
        ok: statusStr === "completed",
        requestId: doc["execId"],
        hostId: doc["hostId"],
        status: statusStr,
        exitCode: doc["exitCode"],
        signal: doc["signal"],
        stdout,
        stderr,
        truncated: Boolean(doc["truncated"]),
        durationMs: typeof doc["durationMs"] === "number" ? doc["durationMs"] : 0,
        ...(typeof doc["refusalCode"] === "string" && doc["refusalCode"]
          ? { code: doc["refusalCode"] }
          : {}),
        ...(typeof doc["error"] === "string" && doc["error"] ? { error: doc["error"] } : {})
      }
    }
  } finally {
    if (cleanupHolder.timer) clearTimeout(cleanupHolder.timer)
    try {
      if (cleanupHolder.unsub) cleanupHolder.unsub()
    } catch {
      // ignore
    }
    await wsClient.close().catch(() => undefined)
  }
}

export const listHostsConvex = async (
  transport: ConvexDesktopTransport,
  fetchImpl: FetchLike = fetch
): Promise<DesktopHttpResponse> => {
  const res = await convexHttpCall(transport, "query", "desktop:listHosts", {}, fetchImpl)
  if (!res.ok) {
    return {
      ok: false,
      status: res.status,
      body: { error: res.error, ...(res.code ? { code: res.code } : {}) }
    }
  }
  return {
    ok: true,
    status: 200,
    body: { hosts: mapConvexSummariesToCliHosts(res.value) }
  }
}

export interface ExecConvexPayload {
  readonly command: string
  readonly hostId?: string | undefined
  readonly grantId?: string | undefined
  readonly epoch?: number | undefined
  readonly cwd?: string | undefined
  readonly timeoutMs?: number | undefined
}

export interface ExecConvexDeps {
  readonly fetchImpl?: FetchLike | undefined
  readonly createWsClientImpl?:
    | ((url: string, options: Readonly<Record<string, unknown>>) => ConvexWsClientLike)
    | null
    | undefined
  readonly makeFunctionRefImpl?: ((name: string) => unknown) | null | undefined
}

export const execConvex = async (
  transport: ConvexDesktopTransport,
  payload: ExecConvexPayload,
  deps: ExecConvexDeps = {}
): Promise<DesktopHttpResponse> => {
  const fetchImpl = deps.fetchImpl ?? fetch
  const hostsRes = await listHostsConvex(transport, fetchImpl)
  if (!hostsRes.ok) return hostsRes
  const hosts = Array.isArray(hostsRes.body["hosts"])
    ? (hostsRes.body["hosts"] as ReadonlyArray<CliHostSummary>)
    : []
  const picked = selectHost(hosts, payload.hostId)
  if (!picked.ok) {
    return { ok: false, status: picked.status, body: { code: picked.code, error: picked.error } }
  }
  const host = picked.host
  if (!host.online) {
    return {
      ok: false,
      status: 503,
      body: { code: "offline", error: `Desktop host "${host.label || host.id}" is offline.` }
    }
  }
  const grant = payload.grantId
    ? host.activeGrants.find((g) => g.id === payload.grantId)
    : host.activeGrants.find((g) => g.rights.includes("terminal") || g.rights.includes("operate"))
  if (!grant) {
    return {
      ok: false,
      status: 403,
      body: {
        code: "revoked",
        error: `No active terminal grant found on host "${host.label || host.id}".`
      }
    }
  }
  const timeoutMs =
    typeof payload.timeoutMs === "number" && Number.isFinite(payload.timeoutMs)
      ? Math.max(1_000, Math.min(180_000, Math.floor(payload.timeoutMs)))
      : 60_000

  const enqueued = await convexHttpCall(
    transport,
    "mutation",
    "desktop:enqueueExec",
    {
      hostId: host.id,
      grantId: grant.id,
      epoch:
        typeof payload.epoch === "number" && Number.isFinite(payload.epoch)
          ? payload.epoch
          : grant.epoch,
      command: payload.command,
      ...(payload.cwd ? { cwd: payload.cwd } : {}),
      timeoutMs
    },
    fetchImpl
  )
  if (!enqueued.ok) {
    return {
      ok: false,
      status: enqueued.status,
      body: { error: enqueued.error, ...(enqueued.code ? { code: enqueued.code } : {}) }
    }
  }

  const execId =
    isRecord(enqueued.value) && typeof enqueued.value["execId"] === "string"
      ? enqueued.value["execId"]
      : ""

  const watched = await watchExecReactive({
    transport,
    execId,
    timeoutMs: timeoutMs + 10_000,
    fetchImpl,
    createWsClientImpl: deps.createWsClientImpl ?? null,
    makeFunctionRefImpl: deps.makeFunctionRefImpl ?? null
  })
  if (watched.unavailable && transport.httpFallback) {
    return requestJson(
      transport.httpFallback,
      "POST",
      transport.httpFallback.execPath,
      transport.httpFallback.accountId
        ? { ...payload, accountId: transport.httpFallback.accountId }
        : payload,
      fetchImpl
    )
  }
  if (watched.unavailable) {
    return { ok: false, status: 502, body: { error: watched.error } }
  }
  return {
    ok: watched.ok,
    status: watched.status,
    body: watched.body
  }
}

export const listHostsAnyTransport = async (
  transport: DesktopTransport,
  deps: ExecConvexDeps = {}
): Promise<DesktopHttpResponse> => {
  const fetchImpl = deps.fetchImpl ?? fetch
  if (transport.mode === "convex") {
    let res = await listHostsConvex(transport, fetchImpl)
    if (!res.ok && transport.httpFallback) {
      res = await requestJson(
        transport.httpFallback,
        "GET",
        transport.httpFallback.hostsPath,
        undefined,
        fetchImpl
      )
    }
    return res
  }
  return requestJson(transport, "GET", transport.hostsPath, undefined, fetchImpl)
}
