/**
 * Authenticated Paired Host Network Gateway (`psi pair` / `psi --serve --pairable`).
 *
 * Keeps `ServerProcess` & `0600` `service.json` strictly on `127.0.0.1` while opening
 * a dedicated authenticated HTTP listener on LAN/Tailscale interfaces (`0.0.0.0`)
 * that forwards only into the token-gated `ServerFetch` handler (and adds `psionic://app`
 * CORS headers on responses so both native `URLSession` and `WKWebView` work seamlessly).
 */
import http from "node:http"
import type net from "node:net"
import {
  PREVIEW_CSP_HEADER,
  handlePreviewWebSocketUpgrade,
  parsePreviewRoutePath
} from "./browserPreviewTunnel.ts"
import {
  startPsionicMdnsResponder,
  type StartedPsionicMdnsResponder
} from "./mdnsAdvertise.ts"
import {
  createGatewayInternalSecret,
  registerTrustedGatewaySecret
} from "./tailnetAdmission.ts"
import {
  DEFAULT_MAX_REQUEST_BODY_BYTES,
  resolveMaxRequestBodyBytes
} from "./mobileAttachmentUpload.ts"
import { getMobileCorsHeaders } from "./mobilePairingRoutes.ts"
import {
  hasUnsafeRawUrlTraversal,
  isRawFenixHttpfsTarget
} from "./mobileWorkspaceFsRoutes.ts"

export { hasUnsafeRawUrlTraversal, isRawFenixHttpfsTarget }

export interface PairedGatewayMdnsOptions {
  readonly serverId: string
  readonly hostName?: string | undefined
  readonly version?: string | undefined
  readonly hostLabel?: string | undefined
  readonly bindPort?: number | undefined
  readonly bindAddress?: string | undefined
  readonly multicastIpv4?: string | undefined
  readonly enableIpv6?: boolean | undefined
  readonly ipv4Addresses?: ReadonlyArray<string> | undefined
}

export interface StartedPairedGateway {
  readonly host: string
  readonly port: number
  readonly mdnsBoundPort?: number | undefined
  readonly close: () => Promise<void>
}

export type CanonicalizedGatewayTarget =
  | {
      readonly ok: true
      readonly pathname: string
      readonly decodedPathname: string
      readonly search: string
    }
  | {
      readonly ok: false
      readonly message: string
    }

function resolveCanonicalPathname(rawPathname: string): string {
  let pathname = new URL(rawPathname.replace(/^\/+/, "/"), "http://127.0.0.1").pathname.replace(
    /^\/+/,
    "/"
  )
  let guard = 0
  while (
    guard < 8 &&
    (pathname.startsWith("//") ||
      pathname.includes("/./") ||
      pathname.includes("/../") ||
      pathname.endsWith("/.") ||
      pathname.endsWith("/.."))
  ) {
    pathname = new URL(pathname.replace(/^\/+/, "/"), "http://127.0.0.1").pathname.replace(
      /^\/+/,
      "/"
    )
    guard += 1
  }
  return pathname || "/"
}

export function canonicalizeGatewayRequestTarget(rawUrl: string): CanonicalizedGatewayTarget {
  const input = rawUrl === "" ? "/" : rawUrl
  if (/[\u0000-\u0020\u007f]/.test(input)) {
    return { ok: false, message: "Invalid control characters in request target" }
  }
  let target = input
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(target)) {
    try {
      const abs = new URL(target)
      target = `${abs.pathname || "/"}${abs.search || ""}`
    } catch {
      return { ok: false, message: "Malformed absolute request target" }
    }
  }
  const hashIdx = target.indexOf("#")
  if (hashIdx >= 0) {
    target = target.slice(0, hashIdx)
  }
  const qIdx = target.indexOf("?")
  const rawPathPart = qIdx >= 0 ? target.slice(0, qIdx) : target
  const rawSearchPart = qIdx >= 0 ? target.slice(qIdx) : ""

  let decodedRaw: string
  try {
    decodedRaw = decodeURIComponent(rawPathPart)
  } catch {
    return { ok: false, message: "Malformed percent-encoding in request path" }
  }
  if (/[\u0000-\u001f\u007f]/.test(decodedRaw)) {
    return { ok: false, message: "Control character in decoded request path" }
  }

  const slashNormalized = rawPathPart
    .replaceAll("\\", "/")
    .replace(/%5c/gi, "/")
    .replace(/%2e/gi, ".")
  const withLeadingSlash = slashNormalized.startsWith("/")
    ? slashNormalized.replace(/^\/+/, "/")
    : `/${slashNormalized}`

  let parsedUrl: URL
  try {
    parsedUrl = new URL(`${withLeadingSlash}${rawSearchPart}`, "http://127.0.0.1")
  } catch {
    return { ok: false, message: "Malformed request target" }
  }
  const pathname = resolveCanonicalPathname(parsedUrl.pathname)
  let decodedPathname = pathname
  try {
    decodedPathname = resolveCanonicalPathname(
      decodeURIComponent(pathname).replaceAll("\\", "/")
    )
  } catch {
    return { ok: false, message: "Malformed percent-encoding in canonicalized path" }
  }
  return {
    ok: true,
    pathname,
    decodedPathname,
    search: parsedUrl.search
  }
}

export function isGatewayMcpPath(pathname: string, decodedPathname?: string): boolean {
  const check = (p: string): boolean => p === "/mcp" || p.startsWith("/mcp/")
  return check(pathname) || (decodedPathname !== undefined && check(decodedPathname))
}

export async function startPairedNetworkGateway(options: {
  readonly handler: (request: Request) => Promise<Response>
  readonly masterSecret: string
  readonly bindHost?: string | undefined
  readonly port?: number | undefined
  readonly daemonPort?: number | undefined
  readonly mdns?: false | PairedGatewayMdnsOptions | undefined
}): Promise<StartedPairedGateway> {
  if (!options.masterSecret || options.masterSecret.trim().length === 0) {
    throw new Error("Refusing to start PairedNetworkGateway without a non-empty masterSecret")
  }
  const bindHost = options.bindHost?.trim() || "0.0.0.0"
  const activeSockets = new Set<net.Socket>()
  const gatewaySecret = createGatewayInternalSecret()
  const unregisterGatewaySecret = registerTrustedGatewaySecret(gatewaySecret)

  const server = http.createServer((req, res) => {
    void (async () => {
      const method = req.method ?? "GET"
      const rawUrl = req.url ?? "/"
      const cors = getMobileCorsHeaders(
        typeof req.headers.origin === "string" ? req.headers.origin : undefined
      )
      if (isRawFenixHttpfsTarget(rawUrl) && hasUnsafeRawUrlTraversal(rawUrl)) {
        res.writeHead(403, {
          "content-type": "application/json",
          "cache-control": "no-store",
          ...cors
        })
        res.end(
          JSON.stringify({
            ok: false,
            _tag: "ForbiddenError",
            url: rawUrl,
            error: "Unsafe path traversal in request URL"
          })
        )
        return
      }
      const canon = canonicalizeGatewayRequestTarget(rawUrl)
      if (!canon.ok) {
        res.writeHead(400, {
          "content-type": "application/json",
          "cache-control": "no-store",
          ...cors
        })
        res.end(
          JSON.stringify({
            _tag: "InvalidRequestError",
            url: rawUrl,
            message: canon.message
          })
        )
        return
      }
      const pathnameOnly = canon.pathname
      if (
        (pathnameOnly === "/api/fenix/fs" || pathnameOnly.startsWith("/api/fenix/fs/")) &&
        hasUnsafeRawUrlTraversal(rawUrl)
      ) {
        res.writeHead(403, {
          "content-type": "application/json",
          "cache-control": "no-store",
          ...cors
        })
        res.end(
          JSON.stringify({
            ok: false,
            _tag: "ForbiddenError",
            url: rawUrl,
            error: "Unsafe path traversal in request URL"
          })
        )
        return
      }
      const normalizedTarget = `${canon.pathname}${canon.search}`
      if (isGatewayMcpPath(canon.pathname, canon.decodedPathname)) {
        res.writeHead(403, {
          "content-type": "application/json",
          "cache-control": "no-store",
          ...cors
        })
        res.end(
          JSON.stringify({
            _tag: "NonLoopbackForbiddenError",
            url: rawUrl,
            message:
              "Loopback MCP endpoints (/mcp, /mcp/up/*) are forbidden on network gateways"
          })
        )
        return
      }
      const isWebSurfaceRoute =
        pathnameOnly === "/" || pathnameOnly === "/favicon.ico" || pathnameOnly === "/auth/session"
      const activeAddr = server.address()
      const boundPort =
        (typeof activeAddr === "object" && activeAddr !== null ? activeAddr.port : 0) ||
        options.port ||
        49375
      const previewRoute =
        parsePreviewRoutePath(canon.pathname) ?? parsePreviewRoutePath(canon.decodedPathname)
      if (
        previewRoute &&
        (previewRoute.port === boundPort ||
          (options.daemonPort !== undefined && previewRoute.port === options.daemonPort))
      ) {
        res.writeHead(403, {
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
          "content-security-policy": PREVIEW_CSP_HEADER
        })
        res.end(
          JSON.stringify({
            _tag: "NonLoopbackForbiddenError",
            message: `Preview tunnel refuses daemon/gateway port ${previewRoute.port}`
          })
        )
        return
      }
      const loopbackAuthority = `127.0.0.1:${boundPort}`
      const hostHeader = isWebSurfaceRoute
        ? (req.headers.host ?? loopbackAuthority)
        : loopbackAuthority
      const url = `http://${hostHeader}${normalizedTarget}`
      const headers = new Headers()
      for (const [key, val] of Object.entries(req.headers)) {
        const lower = key.toLowerCase()
        if (!isWebSurfaceRoute && lower === "host") continue
        if (lower === "x-psionic-remote-ip" || lower === "x-psionic-gateway-secret") continue
        if (typeof val === "string") headers.set(key, val)
        else if (Array.isArray(val)) headers.set(key, val.join(", "))
      }
      if (!isWebSurfaceRoute) {
        headers.set("host", loopbackAuthority)
      }
      headers.set("x-psionic-remote-gateway", "1")
      headers.set("x-psionic-gateway-port", String(boundPort))
      headers.set("x-psionic-gateway-secret", gatewaySecret)
      if (req.socket.remoteAddress) {
        headers.set("x-psionic-remote-ip", req.socket.remoteAddress)
      }

      let bodyBytes: Uint8Array | undefined
      if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
        const maxBodyBytes = resolveMaxRequestBodyBytes(
          method,
          normalizedTarget,
          DEFAULT_MAX_REQUEST_BODY_BYTES
        )
        const chunks: Array<Buffer> = []
        let total = 0
        for await (const chunk of req) {
          const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer)
          total += buf.byteLength
          if (total > maxBodyBytes) {
            res.writeHead(413, { "content-type": "application/json" })
            res.end(JSON.stringify({ _tag: "InvalidRequestError", message: "Payload too large" }))
            return
          }
          chunks.push(buf)
        }
        if (total > 0) bodyBytes = Buffer.concat(chunks)
      }

      const abortCtrl = new AbortController()
      const onDisconnect = (): void => {
        if (!abortCtrl.signal.aborted) abortCtrl.abort()
      }
      req.once("aborted", onDisconnect)
      res.once("close", onDisconnect)

      try {
        const webReq = new Request(url, {
          method,
          headers,
          ...(bodyBytes !== undefined ? { body: new Uint8Array(bodyBytes) } : {}),
          signal: abortCtrl.signal
        })
        const webRes = await options.handler(webReq)
        const outHeaders: Record<string, string | Array<string>> = {
          ...getMobileCorsHeaders(
            typeof req.headers.origin === "string" ? req.headers.origin : undefined
          )
        }
        webRes.headers.forEach((v, k) => {
          outHeaders[k] = v
        })
        if (typeof webRes.headers.getSetCookie === "function") {
          const cookies = webRes.headers.getSetCookie()
          if (cookies.length > 0) {
            outHeaders["set-cookie"] = cookies
          }
        }
        res.writeHead(webRes.status, outHeaders)
        if (!webRes.body || method === "HEAD") {
          res.end()
          return
        }
        const reader = webRes.body.getReader()
        const onCancel = (): void => {
          void reader.cancel().catch(() => undefined)
        }
        abortCtrl.signal.addEventListener("abort", onCancel, { once: true })
        try {
          for (;;) {
            const step = await reader.read()
            if (step.done || res.destroyed || res.writableEnded) break
            res.write(step.value)
          }
          if (!res.destroyed && !res.writableEnded) res.end()
        } finally {
          abortCtrl.signal.removeEventListener("abort", onCancel)
          void reader.cancel().catch(() => undefined)
        }
      } catch {
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(500, { "content-type": "application/json" })
          res.end(JSON.stringify({ message: "Internal server error" }))
        } else if (!res.destroyed && !res.writableEnded) {
          res.end()
        }
      } finally {
        req.off("aborted", onDisconnect)
        res.off("close", onDisconnect)
      }
    })()
  })

  server.on("connection", (sock) => {
    activeSockets.add(sock)
    sock.once("close", () => activeSockets.delete(sock))
  })
  server.on("upgrade", (req, sock, head) => {
    const canon = canonicalizeGatewayRequestTarget(req.url ?? "/")
    if (!canon.ok) {
      const body = JSON.stringify({ _tag: "InvalidRequestError", message: canon.message })
      if (!sock.destroyed) {
        sock.end(
          `HTTP/1.1 400 Bad Request\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`
        )
      }
      return
    }
    if (isGatewayMcpPath(canon.pathname, canon.decodedPathname)) {
      const body = JSON.stringify({
        _tag: "NonLoopbackForbiddenError",
        message: "Loopback MCP endpoints (/mcp, /mcp/up/*) are forbidden on network gateways"
      })
      if (!sock.destroyed) {
        sock.end(
          `HTTP/1.1 403 Forbidden\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`
        )
      }
      return
    }
    req.url = `${canon.pathname}${canon.search}`
    const activeAddr = server.address()
    const boundPort =
      (typeof activeAddr === "object" && activeAddr !== null ? activeAddr.port : 0) ||
      options.port ||
      49375
    const forbidden = [
      boundPort,
      ...(options.daemonPort !== undefined && options.daemonPort > 0 ? [options.daemonPort] : [])
    ]
    if (
      !handlePreviewWebSocketUpgrade(req, sock as net.Socket, head, {
        masterSecret: options.masterSecret,
        getForbiddenPorts: () => forbidden
      })
    ) {
      sock.destroy()
    }
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(options.port ?? 0, bindHost, () => resolve())
  })

  const addr = server.address() as net.AddressInfo
  let mdnsHandle: StartedPsionicMdnsResponder | undefined
  if (
    options.mdns &&
    (bindHost !== "127.0.0.1" || options.mdns.bindPort !== undefined)
  ) {
    try {
      mdnsHandle = await startPsionicMdnsResponder({
        serverId: options.mdns.serverId,
        port: addr.port,
        hostName: options.mdns.hostName,
        version: options.mdns.version,
        hostLabel: options.mdns.hostLabel,
        bindPort: options.mdns.bindPort,
        bindAddress: options.mdns.bindAddress,
        multicastIpv4: options.mdns.multicastIpv4,
        enableIpv6: options.mdns.enableIpv6,
        ipv4Addresses: options.mdns.ipv4Addresses
      })
    } catch (err) {
      if (options.mdns.bindPort !== undefined) {
        unregisterGatewaySecret()
        await new Promise<void>((r) => server.close(() => r()))
        throw err
      }
      // Best-effort if OS multicast port 5353 is restricted in container/CI
      mdnsHandle = undefined
    }
  }

  return {
    host: bindHost,
    port: addr.port,
    ...(mdnsHandle ? { mdnsBoundPort: mdnsHandle.boundPort } : {}),
    close: async () => {
      unregisterGatewaySecret()
      if (mdnsHandle) {
        const activeMdns = mdnsHandle
        mdnsHandle = undefined
        await activeMdns.close().catch(() => undefined)
      }
      for (const s of activeSockets) {
        s.destroy()
      }
      activeSockets.clear()
      await new Promise<void>((r) => server.close(() => r()))
    }
  }
}
