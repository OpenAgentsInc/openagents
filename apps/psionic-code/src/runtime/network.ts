/**
 * Layer 2 — Network, Proxy, Custom CA, and Client mTLS Hardening for Psionic Code.
 *
 * Guarantees loopback hosts (`127.0.0.1`, `localhost`, `::1`) always bypass proxies so
 * local Psionic Metal (`http://127.0.0.1:8093`) and Decision-8B loopback calls never fail
 * behind corporate `HTTP_PROXY`/`HTTPS_PROXY` environments, while cleanly loading custom
 * CA bundles (`NODE_EXTRA_CA_CERTS` / `PSIONIC_CA_CERT`) and client mTLS certificates
 * (`PSIONIC_CLIENT_CERT` + `PSIONIC_CLIENT_KEY`).
 */
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import path from "node:path"
import tls from "node:tls"
import zlib from "node:zlib"

export const LOOPBACK_NO_PROXY_HOSTS: ReadonlyArray<string> = [
  "127.0.0.1",
  "localhost",
  "::1"
]

export class NetworkConfigError extends Error {
  readonly code: string
  readonly envVar?: string | undefined
  readonly filePath?: string | undefined

  constructor(
    message: string,
    options: {
      readonly code: string
      readonly envVar?: string | undefined
      readonly filePath?: string | undefined
    }
  ) {
    super(message)
    this.name = "NetworkConfigError"
    this.code = options.code
    this.envVar = options.envVar
    this.filePath = options.filePath
  }
}

export interface NetworkConfigOverrides {
  readonly httpProxy?: string | undefined
  readonly httpsProxy?: string | undefined
  readonly allProxy?: string | undefined
  readonly noProxy?: string | undefined
  readonly caCertPaths?: ReadonlyArray<string> | undefined
  readonly clientCertPath?: string | undefined
  readonly clientKeyPath?: string | undefined
  readonly strict?: boolean | undefined
}

export interface ResolvedNetworkConfig {
  readonly httpProxy?: string | undefined
  readonly httpsProxy?: string | undefined
  readonly allProxy?: string | undefined
  readonly noProxy: string
  readonly caCertPaths: ReadonlyArray<string>
  readonly caCerts: ReadonlyArray<string>
  readonly clientCertPath?: string | undefined
  readonly clientKeyPath?: string | undefined
  readonly clientCert?: string | undefined
  readonly clientKey?: string | undefined
  readonly tlsOptions: tls.ConnectionOptions
  readonly hasProxy: boolean
  readonly hasCustomTls: boolean
  readonly errors: ReadonlyArray<string>
}

function normalizeHostEntry(raw: string): string {
  return raw.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1")
}

function splitNoProxyList(raw: string | undefined): Array<string> {
  if (!raw) return []
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
}

/**
 * Guarantee `127.0.0.1`, `localhost`, and `::1` are always present in both `NO_PROXY`
 * and `no_proxy` so local loopback inference servers never route through an HTTP proxy.
 */
export function ensureLoopbackNoProxy(
  env: Record<string, string | undefined> = process.env
): string {
  const existing = [
    ...splitNoProxyList(env["NO_PROXY"]),
    ...splitNoProxyList(env["no_proxy"])
  ]
  const seen = new Set<string>()
  const merged: Array<string> = []

  for (const item of existing) {
    const key = normalizeHostEntry(item)
    if (!seen.has(key)) {
      seen.add(key)
      merged.push(item)
    }
  }

  for (const host of LOOPBACK_NO_PROXY_HOSTS) {
    const key = normalizeHostEntry(host)
    if (!seen.has(key)) {
      seen.add(key)
      merged.push(host)
    }
  }

  const combined = merged.join(",")
  env["NO_PROXY"] = combined
  env["no_proxy"] = combined
  return combined
}

function isLoopbackHostname(hostname: string): boolean {
  const clean = normalizeHostEntry(hostname)
  if (
    clean === "localhost" ||
    clean === "127.0.0.1" ||
    clean === "::1" ||
    clean === "0:0:0:0:0:0:0:1"
  ) {
    return true
  }
  if (clean.endsWith(".localhost")) return true
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean)) return true
  return false
}

function defaultPortForProtocol(protocol: string): string {
  if (protocol === "https:") return "443"
  if (protocol === "http:") return "80"
  return ""
}

function matchesNoProxyPattern(hostname: string, port: string, rawPattern: string): boolean {
  const trimmed = rawPattern.trim()
  if (trimmed.length === 0) return false
  if (trimmed === "*") return true

  let patternHost = trimmed
  let patternPort: string | undefined

  if (patternHost.startsWith("[")) {
    const closeIdx = patternHost.indexOf("]")
    if (closeIdx > 0) {
      const rest = patternHost.slice(closeIdx + 1)
      patternHost = patternHost.slice(1, closeIdx)
      if (rest.startsWith(":")) {
        patternPort = rest.slice(1)
      }
    }
  } else {
    const firstColon = patternHost.indexOf(":")
    const lastColon = patternHost.lastIndexOf(":")
    if (firstColon !== -1 && firstColon === lastColon) {
      patternPort = patternHost.slice(firstColon + 1)
      patternHost = patternHost.slice(0, firstColon)
    }
  }

  if (patternPort && patternPort !== port) {
    return false
  }

  const hostLower = normalizeHostEntry(hostname)
  const patLower = normalizeHostEntry(patternHost)
  if (patLower.length === 0) return false
  if (hostLower === patLower) return true
  if (patLower.startsWith(".")) {
    return hostLower.endsWith(patLower) || hostLower === patLower.slice(1)
  }
  return hostLower.endsWith(`.${patLower}`)
}

/**
 * Returns `true` when requests to `targetUrl` MUST bypass any configured HTTP/HTTPS proxy.
 * Loopback hosts (`127.0.0.1`, `localhost`, `::1`, `127.*`) ALWAYS bypass proxies.
 */
export function shouldBypassProxy(
  targetUrl: string | URL,
  noProxy?: string | undefined
): boolean {
  let parsed: URL
  try {
    parsed = targetUrl instanceof URL ? targetUrl : new URL(targetUrl)
  } catch {
    return false
  }

  if (isLoopbackHostname(parsed.hostname)) {
    return true
  }

  const effectiveNoProxy =
    noProxy ??
    [process.env["NO_PROXY"], process.env["no_proxy"]]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .join(",")
  const entries = splitNoProxyList(effectiveNoProxy)
  const port = parsed.port || defaultPortForProtocol(parsed.protocol)

  for (const entry of entries) {
    if (matchesNoProxyPattern(parsed.hostname, port, entry)) {
      return true
    }
  }
  return false
}

function splitEnvPathList(raw: string | undefined): Array<string> {
  if (!raw || raw.trim().length === 0) return []
  return raw
    .split(path.delimiter)
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
}

function loadPemFile(
  filePath: string,
  envVar: string,
  kind: "ca" | "cert" | "key"
): { readonly ok: true; readonly pem: string } | { readonly ok: false; readonly error: NetworkConfigError } {
  const resolved = path.resolve(filePath)
  let pem: string
  try {
    pem = fs.readFileSync(resolved, "utf8")
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return {
      ok: false,
      error: new NetworkConfigError(
        `Failed to read ${envVar} PEM file at '${resolved}': ${detail}`,
        { code: "PEM_READ_FAILED", envVar, filePath: resolved }
      )
    }
  }

  const trimmed = pem.trim()
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: new NetworkConfigError(
        `${envVar} PEM file at '${resolved}' is empty.`,
        { code: "PEM_EMPTY", envVar, filePath: resolved }
      )
    }
  }

  if (kind === "ca" || kind === "cert") {
    if (!trimmed.includes("-----BEGIN ") || !trimmed.includes("CERTIFICATE-----")) {
      return {
        ok: false,
        error: new NetworkConfigError(
          `${envVar} file at '${resolved}' does not contain a valid PEM certificate.`,
          { code: "PEM_INVALID_CERT", envVar, filePath: resolved }
        )
      }
    }
  } else if (!trimmed.includes("-----BEGIN ") || !trimmed.includes("KEY-----")) {
    return {
      ok: false,
      error: new NetworkConfigError(
        `${envVar} file at '${resolved}' does not contain a valid PEM private key.`,
        { code: "PEM_INVALID_KEY", envVar, filePath: resolved }
      )
    }
  }

  return { ok: true, pem }
}

function firstNonEmptyEnv(...values: ReadonlyArray<string | undefined>): string | undefined {
  for (const raw of values) {
    const trimmed = raw?.trim()
    if (trimmed && trimmed.length > 0) return trimmed
  }
  return undefined
}

function normalizeProxyUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed || trimmed.length === 0) return undefined
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed
  return `http://${trimmed}`
}

/**
 * Resolve proxy, loopback `NO_PROXY`, custom CA bundles (`NODE_EXTRA_CA_CERTS` /
 * `PSIONIC_CA_CERT`), and client mTLS certificates (`PSIONIC_CLIENT_CERT` + `PSIONIC_CLIENT_KEY`).
 */
export function resolveNetworkConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
  overrides: NetworkConfigOverrides = {}
): ResolvedNetworkConfig {
  const httpProxy = normalizeProxyUrl(
    firstNonEmptyEnv(overrides.httpProxy, env["HTTP_PROXY"], env["http_proxy"])
  )
  const httpsProxy = normalizeProxyUrl(
    firstNonEmptyEnv(overrides.httpsProxy, env["HTTPS_PROXY"], env["https_proxy"])
  )
  const allProxy = normalizeProxyUrl(
    firstNonEmptyEnv(overrides.allProxy, env["ALL_PROXY"], env["all_proxy"])
  )

  const noProxyScratch: Record<string, string | undefined> = {
    NO_PROXY: overrides.noProxy ?? env["NO_PROXY"],
    no_proxy: overrides.noProxy ?? env["no_proxy"]
  }
  const noProxy = ensureLoopbackNoProxy(noProxyScratch)

  const errors: Array<string> = []
  const throwOrRecord = (err: NetworkConfigError): void => {
    if (overrides.strict) {
      throw err
    }
    errors.push(err.message)
  }

  const caEntries: Array<{ readonly filePath: string; readonly envVar: string }> = []
  if (overrides.caCertPaths) {
    for (const p of overrides.caCertPaths) {
      if (p.trim().length > 0) caEntries.push({ filePath: p.trim(), envVar: "caCertPaths" })
    }
  } else {
    for (const p of splitEnvPathList(env["NODE_EXTRA_CA_CERTS"])) {
      caEntries.push({ filePath: p, envVar: "NODE_EXTRA_CA_CERTS" })
    }
    for (const p of splitEnvPathList(env["PSIONIC_CA_CERT"])) {
      caEntries.push({ filePath: p, envVar: "PSIONIC_CA_CERT" })
    }
  }

  const caCertPaths: Array<string> = []
  const caCerts: Array<string> = []
  const seenCa = new Set<string>()
  for (const entry of caEntries) {
    const resolved = path.resolve(entry.filePath)
    if (seenCa.has(resolved)) continue
    seenCa.add(resolved)
    const loaded = loadPemFile(resolved, entry.envVar, "ca")
    if (loaded.ok) {
      caCertPaths.push(resolved)
      caCerts.push(loaded.pem)
    } else {
      throwOrRecord(loaded.error)
    }
  }

  const clientCertRaw = (overrides.clientCertPath ?? env["PSIONIC_CLIENT_CERT"])?.trim() || undefined
  const clientKeyRaw = (overrides.clientKeyPath ?? env["PSIONIC_CLIENT_KEY"])?.trim() || undefined
  let clientCertPath: string | undefined
  let clientKeyPath: string | undefined
  let clientCert: string | undefined
  let clientKey: string | undefined

  if (clientCertRaw && !clientKeyRaw) {
    throwOrRecord(
      new NetworkConfigError(
        "PSIONIC_CLIENT_CERT is set without PSIONIC_CLIENT_KEY; both are required for mTLS.",
        { code: "MTLS_INCOMPLETE_PAIR", envVar: "PSIONIC_CLIENT_KEY", filePath: clientCertRaw }
      )
    )
  } else if (!clientCertRaw && clientKeyRaw) {
    throwOrRecord(
      new NetworkConfigError(
        "PSIONIC_CLIENT_KEY is set without PSIONIC_CLIENT_CERT; both are required for mTLS.",
        { code: "MTLS_INCOMPLETE_PAIR", envVar: "PSIONIC_CLIENT_CERT", filePath: clientKeyRaw }
      )
    )
  } else if (clientCertRaw && clientKeyRaw) {
    const loadedCert = loadPemFile(clientCertRaw, "PSIONIC_CLIENT_CERT", "cert")
    const loadedKey = loadPemFile(clientKeyRaw, "PSIONIC_CLIENT_KEY", "key")
    if (!loadedCert.ok) throwOrRecord(loadedCert.error)
    if (!loadedKey.ok) throwOrRecord(loadedKey.error)
    if (loadedCert.ok && loadedKey.ok) {
      clientCertPath = path.resolve(clientCertRaw)
      clientKeyPath = path.resolve(clientKeyRaw)
      clientCert = loadedCert.pem
      clientKey = loadedKey.pem
    }
  }

  const hasCustomTls = caCerts.length > 0 || (clientCert !== undefined && clientKey !== undefined)
  const tlsOptions: tls.ConnectionOptions = {
    rejectUnauthorized: true,
    ...(caCerts.length > 0 ? { ca: [...tls.rootCertificates, ...caCerts] } : {}),
    ...(clientCert !== undefined && clientKey !== undefined
      ? { cert: clientCert, key: clientKey }
      : {})
  }

  return {
    ...(httpProxy !== undefined ? { httpProxy } : {}),
    ...(httpsProxy !== undefined ? { httpsProxy } : {}),
    ...(allProxy !== undefined ? { allProxy } : {}),
    noProxy,
    caCertPaths,
    caCerts,
    ...(clientCertPath !== undefined ? { clientCertPath } : {}),
    ...(clientKeyPath !== undefined ? { clientKeyPath } : {}),
    ...(clientCert !== undefined ? { clientCert } : {}),
    ...(clientKey !== undefined ? { clientKey } : {}),
    tlsOptions,
    hasProxy: httpProxy !== undefined || httpsProxy !== undefined || allProxy !== undefined,
    hasCustomTls,
    errors
  }
}

export function selectProxyUrl(
  targetUrl: string | URL,
  config: Pick<ResolvedNetworkConfig, "httpProxy" | "httpsProxy" | "noProxy"> & {
    readonly allProxy?: string | undefined
  }
): string | undefined {
  if (shouldBypassProxy(targetUrl, config.noProxy)) {
    return undefined
  }
  let parsed: URL
  try {
    parsed = targetUrl instanceof URL ? targetUrl : new URL(targetUrl)
  } catch {
    return undefined
  }
  if (parsed.protocol === "https:") {
    return config.httpsProxy ?? config.allProxy ?? config.httpProxy
  }
  if (parsed.protocol === "http:") {
    return config.httpProxy ?? config.allProxy
  }
  return undefined
}

async function normalizeRequestBody(body: BodyInit | null | undefined): Promise<Buffer | undefined> {
  if (body === undefined || body === null) return undefined
  if (typeof body === "string") return Buffer.from(body, "utf8")
  if (body instanceof Uint8Array) return Buffer.from(body)
  if (body instanceof ArrayBuffer) return Buffer.from(body)
  if (body instanceof URLSearchParams) return Buffer.from(body.toString(), "utf8")
  if (body instanceof Blob) return Buffer.from(await body.arrayBuffer())
  if (ArrayBuffer.isView(body)) {
    return Buffer.from(body.buffer, body.byteOffset, body.byteLength)
  }
  // ReadableStream fallback
  const reader = (body as ReadableStream<Uint8Array>).getReader()
  const chunks: Array<Uint8Array> = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) chunks.push(value)
  }
  return Buffer.concat(chunks)
}

function toAbortError(signal: AbortSignal | undefined): Error {
  if (signal?.reason instanceof Error) return signal.reason
  const err = new Error(
    typeof signal?.reason === "string" && signal.reason.length > 0
      ? signal.reason
      : "The operation was aborted."
  )
  err.name = "AbortError"
  return err
}

function buildTlsRequestOptions(
  config: ResolvedNetworkConfig
): Pick<tls.ConnectionOptions, "ca" | "cert" | "key" | "rejectUnauthorized"> {
  return {
    rejectUnauthorized: config.tlsOptions.rejectUnauthorized,
    ...(config.tlsOptions.ca !== undefined ? { ca: config.tlsOptions.ca } : {}),
    ...(config.tlsOptions.cert !== undefined ? { cert: config.tlsOptions.cert } : {}),
    ...(config.tlsOptions.key !== undefined ? { key: config.tlsOptions.key } : {})
  }
}

function incomingMessageToResponse(
  res: http.IncomingMessage,
  method: string,
  responseUrl: string,
  redirected: boolean
): Response {
  const headers = new Headers()
  for (const [k, v] of Object.entries(res.headers)) {
    if (v === undefined) continue
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item)
    } else {
      headers.set(k, v)
    }
  }

  const status = res.statusCode ?? 200
  const statusText = res.statusMessage ?? ""
  const nullBodyStatus =
    method === "HEAD" || status === 101 || status === 204 || status === 205 || status === 304

  const attachMeta = (response: Response): Response => {
    try {
      Object.defineProperty(response, "url", { value: responseUrl, configurable: true })
      Object.defineProperty(response, "redirected", { value: redirected, configurable: true })
    } catch {
      // ignore read-only Response metadata in strict runtimes
    }
    return response
  }

  if (nullBodyStatus) {
    res.resume()
    return attachMeta(new Response(null, { status, statusText, headers }))
  }

  const encoding = (headers.get("content-encoding") ?? "").trim().toLowerCase()
  let bodyStream: NodeJS.ReadableStream = res
  if (encoding === "gzip" || encoding === "x-gzip") {
    headers.delete("content-encoding")
    headers.delete("content-length")
    bodyStream = res.pipe(zlib.createGunzip())
  } else if (encoding === "deflate") {
    headers.delete("content-encoding")
    headers.delete("content-length")
    bodyStream = res.pipe(zlib.createInflate())
  } else if (encoding === "br") {
    headers.delete("content-encoding")
    headers.delete("content-length")
    bodyStream = res.pipe(zlib.createBrotliDecompress())
  }

  let closed = false
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      bodyStream.on("data", (chunk: Buffer | string) => {
        if (closed) return
        controller.enqueue(typeof chunk === "string" ? Buffer.from(chunk) : new Uint8Array(chunk))
      })
      bodyStream.on("end", () => {
        if (closed) return
        closed = true
        controller.close()
      })
      bodyStream.on("error", (err) => {
        if (closed) return
        closed = true
        controller.error(err)
      })
      if (bodyStream !== res) {
        res.on("error", (err) => {
          if (closed) return
          closed = true
          controller.error(err)
        })
      }
    },
    cancel() {
      closed = true
      res.destroy()
      if (bodyStream !== res && "destroy" in bodyStream && typeof bodyStream.destroy === "function") {
        bodyStream.destroy()
      }
    }
  })

  return attachMeta(new Response(stream, { status, statusText, headers }))
}

function redactProxyOrigin(proxyUrl: URL): string {
  return `${proxyUrl.protocol}//${proxyUrl.host}`
}

const MAX_CONCURRENT_PROXY_TUNNELS_PER_AUTHORITY = 6
const activeTunnelsByAuthority = new Map<
  string,
  { active: number; readonly queue: Array<() => void> }
>()

async function withProxyTunnelSlot<T>(key: string, fn: () => Promise<T>): Promise<T> {
  let state = activeTunnelsByAuthority.get(key)
  if (!state) {
    state = { active: 0, queue: [] }
    activeTunnelsByAuthority.set(key, state)
  }
  if (state.active >= MAX_CONCURRENT_PROXY_TUNNELS_PER_AUTHORITY) {
    await new Promise<void>((resolve) => {
      state!.queue.push(resolve)
    })
  }
  state.active += 1
  try {
    return await fn()
  } finally {
    state.active -= 1
    const next = state.queue.shift()
    if (next) {
      next()
    } else if (state.active === 0) {
      activeTunnelsByAuthority.delete(key)
    }
  }
}

function isTransientTunnelHandshakeError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase()
  return (
    msg.includes("socket hang up") ||
    msg.includes("econnreset") ||
    msg.includes("epipe") ||
    msg.includes("closed before")
  )
}

function proxyAuthHeader(proxyUrl: URL): string | undefined {
  if (!proxyUrl.username && !proxyUrl.password) return undefined
  const creds = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`
  return `Basic ${Buffer.from(creds, "utf8").toString("base64")}`
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])
const MAX_REDIRECTS = 20

async function performSingleNodeHttpRequest(
  targetUrl: URL,
  method: string,
  rawHeaders: Record<string, string>,
  bodyBuf: Buffer | undefined,
  signal: AbortSignal | undefined,
  config: ResolvedNetworkConfig,
  proxyUrlStr: string | undefined,
  redirected: boolean
): Promise<Response> {
  if (signal?.aborted) {
    throw toAbortError(signal)
  }

  const tlsReqOpts = buildTlsRequestOptions(config)

  // Case 1: Direct HTTP/HTTPS (with optional custom CA / client mTLS)
  if (!proxyUrlStr) {
    return new Promise<Response>((resolve, reject) => {
      let settled = false
      const settleResolve = (response: Response): void => {
        if (settled) return
        settled = true
        signal?.removeEventListener("abort", onAbort)
        resolve(response)
      }
      const settleReject = (err: unknown): void => {
        if (settled) return
        settled = true
        signal?.removeEventListener("abort", onAbort)
        reject(err)
      }
      const mod = targetUrl.protocol === "https:" ? https : http
      const req = mod.request(
        targetUrl,
        {
          method,
          headers: rawHeaders,
          ...(targetUrl.protocol === "https:" ? tlsReqOpts : {})
        },
        (res) => settleResolve(incomingMessageToResponse(res, method, targetUrl.toString(), redirected))
      )
      const onAbort = (): void => {
        const err = toAbortError(signal)
        req.destroy(err)
        settleReject(err)
      }
      signal?.addEventListener("abort", onAbort, { once: true })
      req.on("error", settleReject)
      if (bodyBuf) req.write(bodyBuf)
      req.end()
    })
  }

  const proxyUrl = new URL(proxyUrlStr)
  if (proxyUrl.protocol !== "http:" && proxyUrl.protocol !== "https:") {
    throw new Error(
      `Unsupported proxy protocol '${proxyUrl.protocol}' in proxy configuration. Use an http:// or https:// proxy.`
    )
  }
  const proxyAuth = proxyAuthHeader(proxyUrl)
  const proxyPort =
    proxyUrl.port ? Number.parseInt(proxyUrl.port, 10) : proxyUrl.protocol === "https:" ? 443 : 80

  // Case 2: Plain HTTP request via HTTP/HTTPS proxy
  if (targetUrl.protocol === "http:") {
    return new Promise<Response>((resolve, reject) => {
      let settled = false
      const settleResolve = (response: Response): void => {
        if (settled) return
        settled = true
        signal?.removeEventListener("abort", onAbort)
        resolve(response)
      }
      const settleReject = (err: unknown): void => {
        if (settled) return
        settled = true
        signal?.removeEventListener("abort", onAbort)
        reject(err)
      }
      const reqHeaders: Record<string, string> = {
        host: targetUrl.host,
        ...rawHeaders,
        ...(proxyAuth ? { "proxy-authorization": proxyAuth } : {})
      }
      const mod = proxyUrl.protocol === "https:" ? https : http
      const req = mod.request(
        {
          hostname: proxyUrl.hostname,
          port: proxyPort,
          method,
          path: targetUrl.toString(),
          headers: reqHeaders,
          ...(proxyUrl.protocol === "https:" ? tlsReqOpts : {})
        },
        (res) => settleResolve(incomingMessageToResponse(res, method, targetUrl.toString(), redirected))
      )
      const onAbort = (): void => {
        const err = toAbortError(signal)
        req.destroy(err)
        settleReject(err)
      }
      signal?.addEventListener("abort", onAbort, { once: true })
      req.on("error", settleReject)
      if (bodyBuf) req.write(bodyBuf)
      req.end()
    })
  }

  // Case 3: HTTPS request via HTTP CONNECT proxy tunnel
  const targetPort = targetUrl.port ? Number.parseInt(targetUrl.port, 10) : 443
  const connectAuthority = `${targetUrl.hostname}:${targetPort}`
  const redactedProxy = redactProxyOrigin(proxyUrl)
  const slotKey = `${redactedProxy}->${connectAuthority}`

  const establishTunnelAndSendOnce = (allowTunnelRetry: boolean): Promise<Response> =>
    withProxyTunnelSlot(
      slotKey,
      () =>
        new Promise<Response>((resolve, reject) => {
          let settled = false
          let tunnelPhase: "proxy_connect" | "proxy_tls" | "upstream_http" = "proxy_connect"
          let activeSocket: import("node:stream").Duplex | undefined
          let activeTlsSocket: tls.TLSSocket | undefined
          let activeInnerReq: http.ClientRequest | undefined

          const settleResolve = (response: Response): void => {
            if (settled) return
            settled = true
            signal?.removeEventListener("abort", onAbort)
            resolve(response)
          }
          const settleReject = (err: unknown, alreadyFormatted = false): void => {
            if (settled) return
            settled = true
            signal?.removeEventListener("abort", onAbort)
            activeInnerReq?.destroy()
            activeTlsSocket?.destroy()
            activeSocket?.destroy()

            if (err instanceof Error && err.name === "AbortError") {
              reject(err)
              return
            }

            if (
              allowTunnelRetry &&
              (tunnelPhase === "proxy_connect" || tunnelPhase === "proxy_tls") &&
              !alreadyFormatted &&
              isTransientTunnelHandshakeError(err) &&
              !signal?.aborted
            ) {
              setTimeout(() => {
                establishTunnelAndSendOnce(false).then(resolve, reject)
              }, 80)
              return
            }

            if (alreadyFormatted) {
              reject(err)
              return
            }

            const rawMsg = err instanceof Error ? err.message : String(err)
            if (tunnelPhase === "proxy_connect") {
              reject(
                new Error(
                  `HTTP proxy CONNECT tunnel to ${connectAuthority} via ${redactedProxy} failed before tunnel establishment (${rawMsg}) — proxy blocked or dropped egress to ${targetUrl.hostname}`
                )
              )
              return
            }
            if (tunnelPhase === "proxy_tls") {
              reject(
                new Error(
                  `HTTP proxy tunnel to ${connectAuthority} via ${redactedProxy} closed before TLS handshake completed (${rawMsg}) — proxy blocked or dropped egress to ${targetUrl.hostname}`
                )
              )
              return
            }
            reject(
              new Error(
                `Upstream HTTPS request to ${connectAuthority} failed after proxy tunnel established: ${rawMsg}`
              )
            )
          }

          const connectMod = proxyUrl.protocol === "https:" ? https : http
          const connectReq = connectMod.request({
            hostname: proxyUrl.hostname,
            port: proxyPort,
            method: "CONNECT",
            path: connectAuthority,
            agent: false,
            headers: {
              host: connectAuthority,
              ...(proxyAuth ? { "proxy-authorization": proxyAuth } : {})
            },
            ...(proxyUrl.protocol === "https:" ? tlsReqOpts : {})
          })

          const onAbort = (): void => {
            const err = toAbortError(signal)
            connectReq.destroy(err)
            activeInnerReq?.destroy(err)
            activeTlsSocket?.destroy(err)
            activeSocket?.destroy(err)
            settleReject(err, true)
          }
          signal?.addEventListener("abort", onAbort, { once: true })

          connectReq.on("error", (err) => settleReject(err))

          const rejectConnectStatus = (statusCode: number | undefined, statusMessage?: string): void => {
            const code = statusCode ?? "unknown"
            const reason = statusMessage ? ` ${statusMessage}` : ""
            if (statusCode === 407) {
              settleReject(
                new Error(
                  `HTTP proxy authentication failed (status 407${reason}) for ${connectAuthority} via ${redactedProxy} — check HTTPS_PROXY credentials`
                ),
                true
              )
              return
            }
            if (statusCode === 403 || statusCode === 401 || statusCode === 451) {
              settleReject(
                new Error(
                  `HTTP proxy blocked CONNECT tunnel (status ${code}${reason}) to ${connectAuthority} via ${redactedProxy} — host ${targetUrl.hostname} is not allowlisted by proxy`
                ),
                true
              )
              return
            }
            settleReject(
              new Error(
                `HTTP proxy CONNECT to ${connectAuthority} via ${redactedProxy} failed with status ${code}${reason}`
              ),
              true
            )
          }

          // Some proxies emit a regular HTTP response (e.g. 407/403/502) instead of upgrading to CONNECT
          connectReq.on("response", (proxyRes) => {
            proxyRes.resume()
            rejectConnectStatus(proxyRes.statusCode, proxyRes.statusMessage)
          })

          connectReq.on("connect", (proxyRes, socket, head) => {
            activeSocket = socket
            if (proxyRes.statusCode !== 200) {
              socket.destroy()
              rejectConnectStatus(proxyRes.statusCode, proxyRes.statusMessage)
              return
            }

            if (signal?.aborted) {
              socket.destroy()
              settleReject(toAbortError(signal), true)
              return
            }

            if (head && head.length > 0) {
              socket.unshift(head)
            }

            tunnelPhase = "proxy_tls"
            if ("setNoDelay" in socket && typeof socket.setNoDelay === "function") {
              socket.setNoDelay(true)
            }
            socket.on("error", (err) => settleReject(err))

            const tlsSocket = tls.connect({
              socket,
              servername: targetUrl.hostname,
              ALPNProtocols: ["http/1.1"],
              ...tlsReqOpts
            })
            activeTlsSocket = tlsSocket
            tlsSocket.on("error", (err) => settleReject(err))

            tlsSocket.once("secureConnect", () => {
              if (settled) return
              if (signal?.aborted) {
                tlsSocket.destroy()
                settleReject(toAbortError(signal), true)
                return
              }
              tunnelPhase = "upstream_http"

              const tunnelAgent = new https.Agent({ keepAlive: false })
              tunnelAgent.createConnection = () => tlsSocket

              const innerReq = https.request(
                {
                  hostname: targetUrl.hostname,
                  port: targetPort,
                  method,
                  path: `${targetUrl.pathname}${targetUrl.search}`,
                  agent: tunnelAgent,
                  headers: {
                    host: targetUrl.host,
                    connection: "close",
                    ...rawHeaders
                  }
                },
                (res) => {
                  settleResolve(
                    incomingMessageToResponse(res, method, targetUrl.toString(), redirected)
                  )
                }
              )
              activeInnerReq = innerReq
              innerReq.on("error", (err) => settleReject(err))
              if (bodyBuf && bodyBuf.byteLength > 0) innerReq.write(bodyBuf)
              innerReq.end()
            })
          })

          connectReq.end()
        })
    )

  return establishTunnelAndSendOnce(true)
}

async function performNodeHttpRequest(
  initialUrl: URL,
  init: RequestInit,
  config: ResolvedNetworkConfig,
  initialProxyUrlStr: string | undefined
): Promise<Response> {
  let method = (init.method ?? "GET").toUpperCase()
  const headers = new Headers(init.headers)
  let bodyBuf = await normalizeRequestBody(init.body)
  const signal = init.signal ?? undefined
  const redirectMode = init.redirect ?? "follow"

  let currentUrl = initialUrl
  let currentProxyUrlStr = initialProxyUrlStr

  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const rawHeaders: Record<string, string> = {}
    headers.forEach((value, key) => {
      // Strip HTTP/2-only `TE: trailers` (WHATWG forbidden request header emitted by
      // tonic-web-wasm-client on gRPC-Web calls) so strict RFC 9112 / Envoy HTTP/1.1
      // proxies & gateways never reset the connection (#15027, #15028).
      if (key.toLowerCase() === "te" && value.trim().toLowerCase() === "trailers") {
        return
      }
      rawHeaders[key] = value
    })
    if (bodyBuf && !headers.has("content-length")) {
      rawHeaders["content-length"] = String(bodyBuf.byteLength)
    } else if (!bodyBuf && (method === "POST" || method === "PUT") && !headers.has("content-length")) {
      rawHeaders["content-length"] = "0"
    }

    const res = await performSingleNodeHttpRequest(
      currentUrl,
      method,
      rawHeaders,
      bodyBuf,
      signal,
      config,
      currentProxyUrlStr,
      hop > 0
    )

    const location = res.headers.get("location")
    if (!REDIRECT_STATUSES.has(res.status) || !location) {
      return res
    }

    if (redirectMode === "manual") {
      return res
    }
    if (redirectMode === "error") {
      res.body?.cancel().catch(() => {})
      throw new TypeError("fetch failed: redirect mode is set to error")
    }
    if (hop >= MAX_REDIRECTS) {
      res.body?.cancel().catch(() => {})
      throw new TypeError("fetch failed: maximum redirect count exceeded")
    }

    res.body?.cancel().catch(() => {})
    const nextUrl = new URL(location, currentUrl)
    if (nextUrl.origin !== currentUrl.origin) {
      headers.delete("authorization")
      headers.delete("cookie")
      headers.delete("proxy-authorization")
    }
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
      method = "GET"
      bodyBuf = undefined
      headers.delete("content-length")
      headers.delete("content-type")
    }
    currentUrl = nextUrl
    currentProxyUrlStr = selectProxyUrl(currentUrl, config)
  }

  throw new TypeError("fetch failed: maximum redirect count exceeded")
}

const HARDENED_FETCH_SYMBOL = Symbol.for("psionic.hardenedNetworkFetch")
const RAW_BASE_FETCH_SYMBOL = Symbol.for("psionic.rawBaseFetch")
const HARDENED_FETCH_INSTALLED_SYMBOL = Symbol.for("psionic.hardenedNetworkFetchInstalled")

function unwrapRawBaseFetch(candidate: typeof fetch): typeof fetch {
  const rec = candidate as unknown as Record<PropertyKey, unknown>
  if (typeof rec[RAW_BASE_FETCH_SYMBOL] === "function") {
    return rec[RAW_BASE_FETCH_SYMBOL] as typeof fetch
  }
  const g = globalThis as Record<PropertyKey, unknown>
  if (rec[HARDENED_FETCH_SYMBOL] === true && typeof g[RAW_BASE_FETCH_SYMBOL] === "function") {
    return g[RAW_BASE_FETCH_SYMBOL] as typeof fetch
  }
  return candidate
}

function copyFetchMetadata(wrapped: typeof fetch, baseFetch: typeof fetch): typeof fetch {
  if ("preconnect" in baseFetch && typeof baseFetch.preconnect === "function") {
    ;(wrapped as unknown as { preconnect: unknown }).preconnect = baseFetch.preconnect.bind(
      baseFetch
    )
  }
  ;(wrapped as unknown as Record<PropertyKey, unknown>)[HARDENED_FETCH_SYMBOL] = true
  ;(wrapped as unknown as Record<PropertyKey, unknown>)[RAW_BASE_FETCH_SYMBOL] =
    unwrapRawBaseFetch(baseFetch)
  return wrapped
}

/**
 * Create a `fetch`-compatible function enforcing loopback proxy bypass, HTTP/HTTPS/ALL
 * proxy routing (including proxy Basic auth & CONNECT tunneling), custom CA bundles
 * (`NODE_EXTRA_CA_CERTS` / `PSIONIC_CA_CERT`), and client mTLS certificates
 * (`PSIONIC_CLIENT_CERT` + `PSIONIC_CLIENT_KEY`).
 */
export function createHardenedFetch(
  config?: ResolvedNetworkConfig,
  baseFetch: typeof fetch = fetch
): typeof fetch {
  const resolved = config ?? resolveNetworkConfig()
  if (resolved.errors.length > 0) {
    throw new NetworkConfigError(
      `Invalid network/TLS configuration: ${resolved.errors.join("; ")}`,
      { code: "INVALID_NETWORK_CONFIG" }
    )
  }

  const underlyingFetch = unwrapRawBaseFetch(baseFetch)

  const wrapped = (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    let urlStr: string
    let mergedInit: RequestInit = init ?? {}
    if (input instanceof Request) {
      urlStr = input.url
      const reqHeaders = new Headers(input.headers)
      if (init?.headers) {
        new Headers(init.headers).forEach((v, k) => reqHeaders.set(k, v))
      }
      const resolvedBody = init?.body ?? (input.body ? await input.clone().arrayBuffer() : null)
      const resolvedSignal = init?.signal ?? input.signal
      mergedInit = {
        method: init?.method ?? input.method,
        headers: reqHeaders,
        redirect: init?.redirect ?? input.redirect,
        ...(resolvedBody !== null ? { body: resolvedBody } : {}),
        ...(resolvedSignal !== null ? { signal: resolvedSignal } : {})
      }
    } else {
      urlStr = input instanceof URL ? input.toString() : input
    }

    const parsed = new URL(urlStr)
    const proxyUrl = selectProxyUrl(parsed, resolved)
    const needsCustomTransport =
      proxyUrl !== undefined || (parsed.protocol === "https:" && resolved.hasCustomTls)

    if (!needsCustomTransport) {
      return underlyingFetch(input, init)
    }

    return performNodeHttpRequest(parsed, mergedInit, resolved, proxyUrl)
  }) as typeof fetch

  return copyFetchMetadata(wrapped, underlyingFetch)
}

const ENV_NETWORK_KEYS = [
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "ALL_PROXY",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
  "NODE_EXTRA_CA_CERTS",
  "PSIONIC_CA_CERT",
  "PSIONIC_CLIENT_CERT",
  "PSIONIC_CLIENT_KEY"
] as const

function computeNetworkEnvSignature(
  env: Readonly<Record<string, string | undefined>>
): { readonly hasAny: boolean; readonly key: string } {
  let hasAny = false
  const parts: Array<string> = []
  for (const name of ENV_NETWORK_KEYS) {
    const val = env[name]?.trim() ?? ""
    if (
      val.length > 0 &&
      name !== "NO_PROXY" &&
      name !== "no_proxy"
    ) {
      hasAny = true
    }
    parts.push(val)
  }
  return { hasAny, key: parts.join("\0") }
}

let cachedEnvSig = ""
let cachedResolvedConfig: ResolvedNetworkConfig | undefined

function getCachedResolvedNetworkConfig(
  env: Readonly<Record<string, string | undefined>>
): ResolvedNetworkConfig | undefined {
  const sig = computeNetworkEnvSignature(env)
  if (!sig.hasAny) return undefined
  if (sig.key === cachedEnvSig && cachedResolvedConfig !== undefined) {
    return cachedResolvedConfig
  }
  const resolved = resolveNetworkConfig(env)
  cachedEnvSig = sig.key
  cachedResolvedConfig = resolved
  return resolved
}

/**
 * Resolve a `fetch` implementation that honors `HTTP_PROXY`/`HTTPS_PROXY`/`ALL_PROXY`/
 * `NO_PROXY` and custom CA/mTLS settings from `env`. Returns `baseFetch` untouched when
 * no proxy or custom TLS env vars are configured.
 */
export function resolveNetworkFetch(
  env: Readonly<Record<string, string | undefined>> = process.env,
  baseFetch: typeof fetch = fetch
): typeof fetch {
  const resolved = getCachedResolvedNetworkConfig(env)
  if (!resolved || (!resolved.hasProxy && !resolved.hasCustomTls)) {
    return baseFetch
  }
  const underlyingFetch = unwrapRawBaseFetch(baseFetch)
  if (resolved.errors.length > 0) {
    const errorMsg = `Invalid network/TLS configuration: ${resolved.errors.join("; ")}`
    return copyFetchMetadata(
      (async () => {
        throw new NetworkConfigError(errorMsg, { code: "INVALID_NETWORK_CONFIG" })
      }) as typeof fetch,
      underlyingFetch
    )
  }
  return createHardenedFetch(resolved, underlyingFetch)
}

/**
 * Install the env-aware hardened proxy/TLS fetch wrapper on `globalThis.fetch` (idempotent).
 * Every `fetch()` / `globalThis.fetch()` call across auth, Cloud inference, and tools
 * automatically honors `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY`, custom CAs,
 * and client mTLS across both Node and Bun runtimes (including compiled Bun binaries).
 */
export function installHardenedNetworkFetch(): boolean {
  const g = globalThis as Record<PropertyKey, unknown>
  if (g[HARDENED_FETCH_INSTALLED_SYMBOL] === true) {
    return false
  }
  if (typeof globalThis.fetch !== "function") {
    return false
  }
  const rawBaseFetch = unwrapRawBaseFetch(globalThis.fetch)
  g[RAW_BASE_FETCH_SYMBOL] = rawBaseFetch

  const dynamicWrapped = ((input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const resolved = getCachedResolvedNetworkConfig(process.env)
    if (!resolved || (!resolved.hasProxy && !resolved.hasCustomTls)) {
      return rawBaseFetch(input, init)
    }
    if (resolved.errors.length > 0) {
      return Promise.reject(
        new NetworkConfigError(`Invalid network/TLS configuration: ${resolved.errors.join("; ")}`, {
          code: "INVALID_NETWORK_CONFIG"
        })
      )
    }
    return createHardenedFetch(resolved, rawBaseFetch)(input, init)
  }) as typeof fetch

  globalThis.fetch = copyFetchMetadata(dynamicWrapped, rawBaseFetch)
  g[HARDENED_FETCH_INSTALLED_SYMBOL] = true
  return true
}
