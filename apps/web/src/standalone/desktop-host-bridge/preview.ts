// Firm reason: 6 (Approved apps/web strict TypeScript standalone desktop-host-bridge module: preview, #14322).
import { execFileSync } from "node:child_process"
import fs from "node:fs"
import { asObj, isObj } from "./bridge-types.ts"
import {
  DESKTOP_PREVIEW_COMMAND_PREFIX,
  activeDesktopBridgePorts,
  buildSanitizedDesktopChildEnv
} from "./constants-and-env.ts"
import type { DesktopCommandExecutionOutcome } from "./worktree.ts"

const DESKTOP_PREVIEW_DEFAULT_BLOCKED_PORTS = new Set<number>([
  22, 23, 25, 53, 111, 135, 139, 445,
  2375, 2376, 3210, 3211, 3306, 4774, 4775,
  5432, 6379, 8080, 8787, 9222, 11211, 27017
])

const DESKTOP_PREVIEW_MAX_BODY_BYTES = 160 * 1024

const DESKTOP_PREVIEW_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/

const DESKTOP_PREVIEW_LSOF_LOCAL_TOKENS = new Set<string>([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "[::1]",
  "*",
  "[::]"
])

const DESKTOP_PREVIEW_STRIPPED_REQ_HEADERS = new Set<string>([
  "host",
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "authorization",
  "cookie",
  "x-oa-sandbox-token",
  "x-oa-session-secret",
  "x-oa-gateway-secret"
])

export type PreviewFetchFn = (url: string, init?: RequestInit) => Promise<Response>

export interface ValidateDesktopPreviewTargetOptions {
  readonly host?: unknown
  readonly port?: unknown
  readonly path?: unknown
  readonly extraBlockedPorts?: Iterable<number> | null | undefined
}

export type ValidateDesktopPreviewTargetResult =
  | {
      readonly ok: false
      readonly status: number
      readonly code: string
      readonly error: string
    }
  | {
      readonly ok: true
      readonly host: "127.0.0.1" | "::1"
      readonly port: number
      readonly path: string
      readonly url: string
    }

interface RawListeningPortEntry {
  readonly port: number
  readonly pid: number | null
  readonly processName: string | null
}

export interface DiscoveredDesktopPort {
  readonly port: number
  readonly host: "localhost"
  readonly url: string
  readonly pid: number | null
  readonly processName: string | null
  readonly title?: string | undefined
  readonly protocol: "http"
  readonly source: "desktop_host"
}

export interface DiscoverDesktopListeningPortsOptions {
  readonly extraBlockedPorts?: Iterable<number> | null | undefined
  readonly probeHttp?: boolean | undefined
  readonly fetchImpl?: PreviewFetchFn | undefined
}

export interface DesktopPreviewHandlerOptions {
  readonly extraBlockedPorts?: Iterable<number> | null | undefined
  readonly fetchImpl?: PreviewFetchFn | undefined
}

export type DesktopPreviewResponse =
  | {
      readonly ok: false
      readonly status: number
      readonly code: string
      readonly error: string
    }
  | {
      readonly ok: true
      readonly action: "discover_ports"
      readonly servers: ReadonlyArray<DiscoveredDesktopPort>
    }
  | {
      readonly ok: true
      readonly action: "proxy_http"
      readonly data: {
        readonly status: number
        readonly contentType: string
        readonly headers: Record<string, string>
        readonly bodyBase64: string
        readonly truncated: boolean
        readonly url: string
      }
    }
  | {
      readonly ok: true
      readonly action: "snapshot"
      readonly data: {
        readonly url: string
        readonly title: string
        readonly status: number
        readonly contentType: string
        readonly htmlExcerpt: string
        readonly backend: "tunnel"
      }
    }

export interface BridgeApiClientOptions {
  readonly origin?: string | undefined
  readonly token?: string | undefined
  readonly cookie?: string | undefined
  readonly httpOnly?: boolean | undefined
  readonly syncUrl?: string | undefined
  /** @deprecated Compatibility alias for `syncUrl` */
  readonly convexUrl?: string | undefined
}

export interface ApiJsonResponse {
  readonly ok: boolean
  readonly status: number
  readonly body: unknown
}

export type AcquireSyncTokenResult =
  | {
      readonly ok: false
      readonly reason: string
      readonly status: number
      readonly error?: string | undefined
      readonly token?: undefined
      readonly expiresAtMs?: undefined
      readonly syncUrl?: undefined
      readonly convexUrl?: undefined
      readonly accountId?: undefined
      readonly sid?: undefined
    }
  | {
      readonly ok: true
      readonly token: string
      readonly expiresAtMs: number
      readonly syncUrl: string
      /** @deprecated Compatibility alias for `syncUrl` */
      readonly convexUrl: string
      readonly accountId: string
      readonly sid: string
      readonly reason?: undefined
      readonly status?: undefined
      readonly error?: undefined
    }

const isStrictDesktopLoopbackHost = (rawHost: unknown): boolean => {
  const lower = String(rawHost || "").trim().toLowerCase()
  if (!lower) return false
  if (lower === "localhost" || lower === "127.0.0.1" || lower === "::1" || lower === "[::1]") {
    return true
  }
  const bare = lower.startsWith("[") && lower.endsWith("]") ? lower.slice(1, -1) : lower
  if (bare === "::1" || bare === "0:0:0:0:0:0:0:1") return true
  return bare.endsWith(".localhost") && /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.localhost$/.test(bare)
}

export const validateDesktopPreviewTarget = ({
  host = "127.0.0.1",
  port,
  path: reqPath = "/",
  extraBlockedPorts = []
}: ValidateDesktopPreviewTargetOptions = {}): ValidateDesktopPreviewTargetResult => {
  const cleanHost = String(host || "127.0.0.1").trim().toLowerCase()
  if (!isStrictDesktopLoopbackHost(cleanHost)) {
    return {
      ok: false,
      status: 403,
      code: "ssrf_blocked",
      error: `Local preview tunnel only allows loopback hosts; "${cleanHost}" is blocked.`
    }
  }
  const portNum = typeof port === "number" ? port : Number(port)
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return {
      ok: false,
      status: 400,
      code: "invalid_url",
      error: "Preview tunnel port must be an integer between 1 and 65535."
    }
  }
  const blocked = new Set<number>(DESKTOP_PREVIEW_DEFAULT_BLOCKED_PORTS)
  for (const p of activeDesktopBridgePorts) blocked.add(p)
  for (const p of extraBlockedPorts || []) {
    if (Number.isInteger(p) && p >= 1 && p <= 65535) blocked.add(p)
  }
  if (blocked.has(portNum)) {
    return {
      ok: false,
      status: 403,
      code: "port_blocked",
      error: `Loopback port ${portNum} is a blocked bridge/control-plane port.`
    }
  }
  const cleanPath = String(reqPath || "/").trim() || "/"
  if (
    !cleanPath.startsWith("/") ||
    cleanPath.startsWith("//") ||
    DESKTOP_PREVIEW_CONTROL_CHAR_RE.test(cleanPath)
  ) {
    return {
      ok: false,
      status: 400,
      code: "invalid_url",
      error: "Preview tunnel path must be a relative path starting with '/'."
    }
  }
  const dialHost = cleanHost === "::1" || cleanHost === "[::1]" ? "::1" : "127.0.0.1"
  const hostLiteral = dialHost === "::1" ? "[::1]" : "127.0.0.1"
  return {
    ok: true,
    host: dialHost,
    port: portNum,
    path: cleanPath,
    url: `http://${hostLiteral}:${portNum}${cleanPath}`
  }
}

const parseDesktopLsofListeningPorts = (raw: string): RawListeningPortEntry[] => {
  const byPort = new Map<number, RawListeningPortEntry>()
  let pid: number | null = null
  let procName: string | null = null
  for (const line of String(raw || "").split("\n")) {
    if (!line) continue
    const tag = line[0]
    const val = line.slice(1)
    if (tag === "p") {
      const n = Number.parseInt(val, 10)
      pid = Number.isInteger(n) && n > 0 ? n : null
      procName = null
    } else if (tag === "c") {
      procName = val.trim() || null
    } else if (tag === "n") {
      const trimmed = val.split(" ", 1)[0]?.trim() || ""
      const lastColon = trimmed.lastIndexOf(":")
      if (lastColon < 0) continue
      const hostPart = trimmed.slice(0, lastColon)
      const portNum = Number.parseInt(trimmed.slice(lastColon + 1), 10)
      if (!DESKTOP_PREVIEW_LSOF_LOCAL_TOKENS.has(hostPart)) continue
      if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) continue
      if (!byPort.has(portNum)) {
        byPort.set(portNum, { port: portNum, pid, processName: procName })
      }
    }
  }
  return Array.from(byPort.values()).sort((a, b) => a.port - b.port)
}

const parseDesktopProcTcpListeningPorts = (raw: string): RawListeningPortEntry[] => {
  const byPort = new Map<number, RawListeningPortEntry>()
  const lines = String(raw || "").split("\n")
  for (let i = 1; i < lines.length; i += 1) {
    const fields = (lines[i] ?? "").trim().split(/\s+/)
    if (fields.length < 10 || fields[3] !== "0A") continue
    const [addrHex, portHex] = (fields[1] || "").split(":")
    if (!addrHex || !portHex) continue
    const upper = addrHex.toUpperCase()
    const isLocal =
      (upper.length === 8 && (upper === "00000000" || upper === "0100007F")) ||
      (upper.length === 32 &&
        (upper === "0".repeat(32) ||
          upper === `${"0".repeat(24)}01000000` ||
          (upper.startsWith(`${"0".repeat(16)}FFFF0000`) &&
            (upper.slice(24) === "00000000" || upper.slice(24) === "0100007F"))))
    if (!isLocal) continue
    const portNum = Number.parseInt(portHex, 16)
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) continue
    if (!byPort.has(portNum)) {
      byPort.set(portNum, { port: portNum, pid: null, processName: null })
    }
  }
  return Array.from(byPort.values()).sort((a, b) => a.port - b.port)
}

export const discoverDesktopListeningPorts = async ({
  extraBlockedPorts = [],
  probeHttp = true,
  fetchImpl = fetch
}: DiscoverDesktopListeningPortsOptions = {}): Promise<DiscoveredDesktopPort[]> => {
  const blocked = new Set<number>(DESKTOP_PREVIEW_DEFAULT_BLOCKED_PORTS)
  for (const p of activeDesktopBridgePorts) blocked.add(p)
  for (const p of extraBlockedPorts || []) {
    if (Number.isInteger(p) && p >= 1 && p <= 65535) blocked.add(p)
  }

  let raw: RawListeningPortEntry[] = []
  if (process.platform === "linux") {
    const tables: string[] = []
    for (const procPath of ["/proc/net/tcp", "/proc/net/tcp6"]) {
      try {
        tables.push(fs.readFileSync(procPath, "utf8"))
      } catch {
        // ignore missing tcp6
      }
    }
    raw = tables.flatMap((t) => parseDesktopProcTcpListeningPorts(t))
  }
  if (raw.length === 0) {
    try {
      const out = execFileSync("lsof", ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcn"], {
        encoding: "utf8",
        timeout: 2500,
        maxBuffer: 2 * 1024 * 1024,
        stdio: ["ignore", "pipe", "ignore"],
        env: buildSanitizedDesktopChildEnv(process.env)
      })
      raw = parseDesktopLsofListeningPorts(out)
    } catch {
      raw = []
    }
  }

  const candidates = raw.filter((e) => !blocked.has(e.port)).slice(0, 24)
  if (!probeHttp) {
    return candidates.map((e) => ({
      port: e.port,
      host: "localhost",
      url: `http://localhost:${e.port}`,
      pid: e.pid,
      processName: e.processName,
      protocol: "http",
      source: "desktop_host"
    }))
  }

  const probed = await Promise.all(
    candidates.map(async (e): Promise<DiscoveredDesktopPort | null> => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 900)
      try {
        const res = await fetchImpl(`http://127.0.0.1:${e.port}/`, {
          method: "GET",
          redirect: "manual",
          signal: controller.signal
        })
        const ct = String(res.headers.get("content-type") || "").toLowerCase()
        const isRedirect = res.status >= 300 && res.status < 400 && Boolean(res.headers.get("location"))
        const isWeb =
          isRedirect ||
          ct.includes("text/html") ||
          ct.includes("application/xhtml+xml") ||
          ct.includes("application/json") ||
          ct.includes("text/plain")
        if (!isWeb) return null
        let title: string | undefined
        if (ct.includes("text/html")) {
          const text = (await res.text().catch(() => "")).slice(0, 16_384)
          const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text)
          if (m && m[1]) title = m[1].replace(/\s+/g, " ").trim().slice(0, 140)
        }
        return {
          port: e.port,
          host: "localhost",
          url: `http://localhost:${e.port}`,
          pid: e.pid,
          processName: e.processName,
          ...(title ? { title } : {}),
          protocol: "http",
          source: "desktop_host"
        }
      } catch {
        return null
      } finally {
        clearTimeout(timer)
      }
    })
  )
  return probed
    .filter((entry): entry is DiscoveredDesktopPort => entry !== null)
    .sort((a, b) => a.port - b.port)
}

export const handleDesktopPreviewRequest = async (
  req: unknown,
  { extraBlockedPorts = [], fetchImpl = fetch }: DesktopPreviewHandlerOptions = {}
): Promise<DesktopPreviewResponse> => {
  if (!isObj(req)) {
    return { ok: false, status: 400, code: "invalid_url", error: "Malformed preview request." }
  }
  const action = req.action
  if (action === "discover_ports") {
    const servers = await discoverDesktopListeningPorts({ extraBlockedPorts, fetchImpl })
    return { ok: true, action: "discover_ports", servers }
  }

  if (action === "proxy_http" || action === "snapshot") {
    const target = validateDesktopPreviewTarget({
      host: req.host,
      port: req.port,
      path: req.path || "/",
      extraBlockedPorts
    })
    if (!target.ok) return target

    const method =
      action === "proxy_http" && (req.method === "HEAD" || req.method === "POST")
        ? req.method
        : "GET"
    const forwardHeaders: Record<string, string> = {}
    if (isObj(req.headers)) {
      for (const [k, v] of Object.entries(req.headers)) {
        const lower = String(k).toLowerCase()
        if (DESKTOP_PREVIEW_STRIPPED_REQ_HEADERS.has(lower)) continue
        if (typeof v === "string") forwardHeaders[k] = v.slice(0, 1024)
      }
    }
    const bodyBuf =
      method === "POST" && typeof req.bodyBase64 === "string" && req.bodyBase64.length > 0
        ? new Uint8Array(
            Buffer.from(req.bodyBase64, "base64").subarray(0, DESKTOP_PREVIEW_MAX_BODY_BYTES)
          )
        : undefined

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 8_000)
    try {
      const res = await fetchImpl(target.url, {
        method,
        headers: forwardHeaders,
        ...(bodyBuf !== undefined ? { body: bodyBuf } : {}),
        redirect: "manual",
        signal: controller.signal
      })
      const rawBuf = Buffer.from(await res.arrayBuffer())
      const truncated = rawBuf.byteLength > DESKTOP_PREVIEW_MAX_BODY_BYTES
      const bounded = truncated ? rawBuf.subarray(0, DESKTOP_PREVIEW_MAX_BODY_BYTES) : rawBuf
      const contentType = String(res.headers.get("content-type") || "application/octet-stream")
      const respHeaders: Record<string, string> = {}
      res.headers.forEach((v, k) => {
        const lower = k.toLowerCase()
        if (lower === "set-cookie") return
        respHeaders[k] = v
      })

      if (action === "proxy_http") {
        return {
          ok: true,
          action: "proxy_http",
          data: {
            status: res.status,
            contentType,
            headers: respHeaders,
            bodyBase64: bounded.toString("base64"),
            truncated,
            url: target.url
          }
        }
      }

      const htmlText = bounded.toString("utf8")
      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(htmlText)
      const title =
        titleMatch && titleMatch[1]
          ? titleMatch[1].replace(/\s+/g, " ").trim().slice(0, 140)
          : target.url
      return {
        ok: true,
        action: "snapshot",
        data: {
          url: target.url,
          title,
          status: res.status,
          contentType,
          htmlExcerpt: htmlText.slice(0, 64_000),
          backend: "tunnel"
        }
      }
    } catch (err) {
      return {
        ok: false,
        status: 502,
        code: "navigation_failed",
        error: `Failed to reach loopback server at ${target.url}: ${err instanceof Error ? err.message : String(err)}`
      }
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    ok: false,
    status: 400,
    code: "invalid_url",
    error: `Unsupported desktop preview action: ${String(action || "")}`
  }
}

export const executeDesktopPreviewCommand = async (
  command: unknown,
  { extraBlockedPorts = [], fetchImpl = fetch }: DesktopPreviewHandlerOptions = {}
): Promise<DesktopCommandExecutionOutcome | null> => {
  if (typeof command !== "string" || !command.startsWith(DESKTOP_PREVIEW_COMMAND_PREFIX)) {
    return null
  }
  const startedAt = Date.now()
  const rest = command.slice(DESKTOP_PREVIEW_COMMAND_PREFIX.length).trim()
  let rawJson = rest
  if (rest.startsWith("b64:")) {
    const encoded = rest.slice(4)
    if (!/^[A-Za-z0-9_-]*$/.test(encoded)) {
      const errRes = {
        ok: false,
        status: 400,
        code: "invalid_url",
        error: "Malformed base64url payload for __oa_preview__ command."
      }
      return {
        refused: false,
        status: "completed",
        exitCode: 1,
        signal: null,
        stdout: `${JSON.stringify(errRes)}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
    try {
      rawJson = Buffer.from(encoded, "base64url").toString("utf8")
    } catch {
      const errRes = {
        ok: false,
        status: 400,
        code: "invalid_url",
        error: "Malformed base64url payload for __oa_preview__ command."
      }
      return {
        refused: false,
        status: "completed",
        exitCode: 1,
        signal: null,
        stdout: `${JSON.stringify(errRes)}\n`,
        stderr: "",
        truncated: false,
        durationMs: Date.now() - startedAt
      }
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(rawJson)
  } catch {
    const errRes = {
      ok: false,
      status: 400,
      code: "invalid_url",
      error: "Malformed JSON payload for __oa_preview__ command."
    }
    return {
      refused: false,
      status: "completed",
      exitCode: 1,
      signal: null,
      stdout: `${JSON.stringify(errRes)}\n`,
      stderr: "",
      truncated: false,
      durationMs: Date.now() - startedAt
    }
  }

  let response: DesktopPreviewResponse
  try {
    response = await handleDesktopPreviewRequest(parsed, { extraBlockedPorts, fetchImpl })
  } catch (err) {
    response = {
      ok: false,
      status: 500,
      code: "upstream_error",
      error: err instanceof Error ? err.message : String(err)
    }
  }

  return {
    refused: false,
    status: "completed",
    exitCode: response.ok ? 0 : 1,
    signal: null,
    stdout: `${JSON.stringify(response)}\n`,
    stderr: "",
    truncated: false,
    durationMs: Date.now() - startedAt
  }
}

export const apiJson = async (
  opts: BridgeApiClientOptions,
  method: string,
  pathname: string,
  body: unknown,
  fetchImpl: PreviewFetchFn = fetch
): Promise<ApiJsonResponse> => {
  const headers: Record<string, string> = {
    accept: "application/json",
    ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    ...(opts.cookie ? { cookie: opts.cookie } : {}),
    ...(body !== undefined ? { "content-type": "application/json" } : {})
  }
  const res = await fetchImpl(`${opts.origin ?? ""}${pathname}`, {
    method,
    headers,
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  })
  const text = await res.text()
  let parsed: unknown = null
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = { error: text || `HTTP ${res.status}` }
  }
  return { ok: res.ok, status: res.status, body: parsed }
}

export const acquireSyncToken = async (
  opts: BridgeApiClientOptions,
  fetchImpl: PreviewFetchFn = fetch
): Promise<AcquireSyncTokenResult> => {
  if (opts.httpOnly) {
    return { ok: false, reason: "http_only_requested", status: 0 }
  }
  if (!opts.origin) {
    return { ok: false, reason: "missing_origin", status: 0 }
  }
  try {
    const res = await apiJson(opts, "POST", "/api/auth/sync-token", undefined, fetchImpl)
    const resBody = asObj(res.body)
    if (!res.ok) {
      return {
        ok: false,
        reason: `sync_token_http_${res.status}`,
        status: res.status,
        error: typeof resBody.error === "string" && resBody.error ? resBody.error : `HTTP ${res.status}`
      }
    }
    const token = typeof resBody.token === "string" ? resBody.token.trim() : ""
    if (!token) {
      return { ok: false, reason: "missing_token", status: res.status }
    }
    const explicitlyDisabled =
      ("syncUrl" in resBody && resBody.syncUrl === null) ||
      ("effuseUrl" in resBody && resBody.effuseUrl === null) ||
      ("convexUrl" in resBody &&
        resBody.convexUrl === null &&
        typeof resBody.syncUrl !== "string" &&
        typeof resBody.effuseUrl !== "string")
    if (explicitlyDisabled) {
      return { ok: false, reason: "sync_unconfigured", status: res.status }
    }
    const rawSyncUrl =
      (typeof resBody.syncUrl === "string" ? resBody.syncUrl.trim() : "") ||
      (typeof resBody.effuseUrl === "string" ? resBody.effuseUrl.trim() : "") ||
      (typeof resBody.convexUrl === "string" ? resBody.convexUrl.trim() : "") ||
      (typeof opts.syncUrl === "string" ? opts.syncUrl.trim() : "") ||
      (typeof opts.convexUrl === "string" ? opts.convexUrl.trim() : "") ||
      opts.origin.trim()
    const syncUrl = rawSyncUrl.replace(/\/+$/, "")
    if (!syncUrl) {
      return { ok: false, reason: "sync_unconfigured", status: res.status }
    }
    const expiresAtMs =
      typeof resBody.expiresAtMs === "number" && Number.isFinite(resBody.expiresAtMs)
        ? resBody.expiresAtMs
        : Date.now() + 9 * 60_000
    return {
      ok: true,
      token,
      expiresAtMs,
      syncUrl,
      convexUrl: syncUrl,
      accountId: typeof resBody.accountId === "string" ? resBody.accountId : "",
      sid: typeof resBody.sid === "string" ? resBody.sid : ""
    }
  } catch (err) {
    return {
      ok: false,
      reason: "network_error",
      status: 0,
      error: err instanceof Error ? err.message : String(err)
    }
  }
}
