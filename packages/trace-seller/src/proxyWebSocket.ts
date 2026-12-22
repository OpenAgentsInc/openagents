/**
 * Proxy-aware RFC 6455 WebSocket client for Nostr relays (`#15012`).
 *
 * Honors `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` / `NO_PROXY` (including
 * `Proxy-Authorization: Basic` CONNECT tunneling) and custom CA bundles
 * (`PSIONIC_CA_CERT` / `NODE_EXTRA_CA_CERTS`) while bypassing proxies for loopback
 * hosts (`127.0.0.1`, `localhost`, `::1`).
 *
 * Falls back to native `globalThis.WebSocket` when no proxy and no custom CA
 * apply, while surfacing structured connection/proxy errors instead of silent drops.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import path from "node:path"
import tls from "node:tls"

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

export interface RelaySocketError extends Error {
  readonly isProxyError?: boolean | undefined
  readonly proxyStatusCode?: number | undefined
}

export interface RelaySocket {
  readonly readyState: number
  readonly usingProxy: boolean
  send(data: string): void
  close(code?: number, reason?: string): void
  onOpen(fn: () => void): void
  onMessage(fn: (text: string) => void): void
  onError(fn: (err: RelaySocketError) => void): void
  onClose(fn: (code: number, reason: string) => void): void
}

export const RELAY_WS_CONNECTING = 0
export const RELAY_WS_OPEN = 1
export const RELAY_WS_CLOSING = 2
export const RELAY_WS_CLOSED = 3

function firstNonEmptyEnv(
  env: Readonly<Record<string, string | undefined>>,
  ...keys: ReadonlyArray<string>
): string | undefined {
  for (const key of keys) {
    const val = env[key]?.trim()
    if (val && val.length > 0) return val
  }
  return undefined
}

function normalizeProxyUrl(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim()
  if (!trimmed) return undefined
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) return trimmed
  return `http://${trimmed}`
}

function isLoopbackHost(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1")
  return (
    clean === "localhost" ||
    clean === "127.0.0.1" ||
    clean === "::1" ||
    clean === "0:0:0:0:0:0:0:1" ||
    clean.endsWith(".localhost") ||
    /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(clean)
  )
}

function shouldBypassProxy(target: URL, env: Readonly<Record<string, string | undefined>>): boolean {
  if (isLoopbackHost(target.hostname)) return true
  const raw = [env["NO_PROXY"], env["no_proxy"]].filter(Boolean).join(",")
  if (!raw.trim()) return false
  const hostLower = target.hostname.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1")
  const port = target.port || (target.protocol === "wss:" || target.protocol === "https:" ? "443" : "80")
  for (const entry of raw.split(",").map((s) => s.trim()).filter(Boolean)) {
    if (entry === "*") return true
    let patHost = entry
    let patPort: string | undefined
    const colon = patHost.lastIndexOf(":")
    if (colon > 0 && !patHost.includes("]")) {
      patPort = patHost.slice(colon + 1)
      patHost = patHost.slice(0, colon)
    }
    if (patPort && patPort !== port) continue
    const patLower = patHost.trim().toLowerCase().replace(/^\[(.*)\]$/, "$1")
    if (!patLower) continue
    if (hostLower === patLower) return true
    if (patLower.startsWith(".")) {
      if (hostLower.endsWith(patLower) || hostLower === patLower.slice(1)) return true
    } else if (hostLower.endsWith(`.${patLower}`)) {
      return true
    }
  }
  return false
}

export function selectRelayProxyUrl(
  relayUrl: string,
  env: Readonly<Record<string, string | undefined>> = process.env
): string | undefined {
  let parsed: URL
  try {
    parsed = new URL(relayUrl)
  } catch {
    return undefined
  }
  if (shouldBypassProxy(parsed, env)) return undefined
  const httpsProxy = normalizeProxyUrl(firstNonEmptyEnv(env, "HTTPS_PROXY", "https_proxy"))
  const httpProxy = normalizeProxyUrl(firstNonEmptyEnv(env, "HTTP_PROXY", "http_proxy"))
  const allProxy = normalizeProxyUrl(firstNonEmptyEnv(env, "ALL_PROXY", "all_proxy"))
  if (parsed.protocol === "wss:" || parsed.protocol === "https:") {
    return httpsProxy ?? allProxy ?? httpProxy
  }
  if (parsed.protocol === "ws:" || parsed.protocol === "http:") {
    return httpProxy ?? allProxy
  }
  return undefined
}

function loadExtraCaCerts(env: Readonly<Record<string, string | undefined>>): Array<string> {
  const certs: Array<string> = []
  for (const key of ["NODE_EXTRA_CA_CERTS", "PSIONIC_CA_CERT"]) {
    const raw = env[key]?.trim()
    if (!raw) continue
    for (const entry of raw.split(path.delimiter).map((s) => s.trim()).filter(Boolean)) {
      try {
        const pem = fs.readFileSync(path.resolve(entry), "utf8").trim()
        if (pem.includes("-----BEGIN ") && pem.includes("CERTIFICATE-----")) {
          certs.push(pem)
        }
      } catch {
        // ignore unreadable CA path
      }
    }
  }
  return certs
}

function proxyAuthHeader(proxyUrl: URL): string | undefined {
  if (!proxyUrl.username && !proxyUrl.password) return undefined
  const creds = `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password)}`
  return `Basic ${Buffer.from(creds, "utf8").toString("base64")}`
}

function makeProxyError(message: string, statusCode?: number): RelaySocketError {
  const err = new Error(message) as RelaySocketError & {
    isProxyError?: boolean
    proxyStatusCode?: number
  }
  err.isProxyError = true
  if (statusCode !== undefined) err.proxyStatusCode = statusCode
  return err
}

function encodeClientFrame(opcode: number, payload: Buffer): Buffer {
  const maskKey = crypto.randomBytes(4)
  const len = payload.length
  let headerLen = 2 + 4
  if (len >= 126 && len < 65536) headerLen = 4 + 4
  else if (len >= 65536) headerLen = 10 + 4

  const frame = Buffer.allocUnsafe(headerLen + len)
  frame[0] = 0x80 | (opcode & 0x0f)
  let offset = 2
  if (len < 126) {
    frame[1] = 0x80 | len
  } else if (len < 65536) {
    frame[1] = 0x80 | 126
    frame.writeUInt16BE(len, 2)
    offset = 4
  } else {
    frame[1] = 0x80 | 127
    frame.writeBigUInt64BE(BigInt(len), 2)
    offset = 10
  }
  maskKey.copy(frame, offset)
  offset += 4
  for (let i = 0; i < len; i += 1) {
    frame[offset + i] = payload[i]! ^ maskKey[i & 3]!
  }
  return frame
}

class TunneledRelayWebSocket implements RelaySocket {
  readyState = RELAY_WS_CONNECTING
  readonly usingProxy: boolean

  private readonly openHandlers: Array<() => void> = []
  private readonly messageHandlers: Array<(text: string) => void> = []
  private readonly errorHandlers: Array<(err: RelaySocketError) => void> = []
  private readonly closeHandlers: Array<(code: number, reason: string) => void> = []
  private socket: net.Socket | tls.TLSSocket | null = null
  private closedNotified = false
  private errorNotified = false
  private recvBuf: Buffer = Buffer.alloc(0)
  private handshakeDone = false
  private expectedAccept = ""
  private fragOpcode = 0
  private fragChunks: Array<Buffer> = []

  constructor(
    relayUrlStr: string,
    proxyUrlStr: string | undefined,
    extraCas: ReadonlyArray<string>,
    timeoutMs: number
  ) {
    this.usingProxy = proxyUrlStr !== undefined
    this.connect(relayUrlStr, proxyUrlStr, extraCas, timeoutMs)
  }

  onOpen(fn: () => void): void {
    this.openHandlers.push(fn)
  }

  onMessage(fn: (text: string) => void): void {
    this.messageHandlers.push(fn)
  }

  onError(fn: (err: RelaySocketError) => void): void {
    this.errorHandlers.push(fn)
  }

  onClose(fn: (code: number, reason: string) => void): void {
    this.closeHandlers.push(fn)
  }

  send(data: string): void {
    if (this.readyState !== RELAY_WS_OPEN || !this.socket || this.socket.destroyed) {
      throw new Error("WebSocket is not open")
    }
    this.socket.write(encodeClientFrame(0x1, Buffer.from(data, "utf8")))
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === RELAY_WS_CLOSED || this.readyState === RELAY_WS_CLOSING) return
    this.readyState = RELAY_WS_CLOSING
    try {
      if (this.socket && !this.socket.destroyed && this.handshakeDone) {
        const reasonBuf = Buffer.from(reason, "utf8")
        const payload = Buffer.allocUnsafe(2 + reasonBuf.length)
        payload.writeUInt16BE(code, 0)
        reasonBuf.copy(payload, 2)
        this.socket.write(encodeClientFrame(0x8, payload))
      }
    } catch {
      // ignore write errors during close
    }
    try {
      this.socket?.destroy()
    } catch {
      // ignore
    }
    this.emitClose(code, reason)
  }

  private emitError(err: RelaySocketError): void {
    if (this.errorNotified) return
    this.errorNotified = true
    for (const fn of this.errorHandlers) fn(err)
  }

  private emitClose(code: number, reason: string): void {
    if (this.closedNotified) return
    this.closedNotified = true
    this.readyState = RELAY_WS_CLOSED
    for (const fn of this.closeHandlers) fn(code, reason)
  }

  private connect(
    relayUrlStr: string,
    proxyUrlStr: string | undefined,
    extraCas: ReadonlyArray<string>,
    timeoutMs: number
  ): void {
    let targetUrl: URL
    try {
      targetUrl = new URL(relayUrlStr)
    } catch (err) {
      queueMicrotask(() => {
        this.emitError(new Error(`Invalid relay URL '${relayUrlStr}': ${String(err)}`))
        this.emitClose(1006, "invalid url")
      })
      return
    }
    const isSecure = targetUrl.protocol === "wss:"
    const targetPort = targetUrl.port ? Number.parseInt(targetUrl.port, 10) : isSecure ? 443 : 80
    const connectAuthority = `${targetUrl.hostname}:${targetPort}`
    const tlsOptions: tls.ConnectionOptions = {
      rejectUnauthorized: true,
      ...(extraCas.length > 0 ? { ca: [...tls.rootCertificates, ...extraCas] } : {})
    }

    const connectTimer = setTimeout(() => {
      if (this.handshakeDone || this.closedNotified) return
      const err = proxyUrlStr
        ? makeProxyError(`Timed out after ${timeoutMs}ms establishing proxy tunnel to ${connectAuthority}`)
        : new Error(`Timed out after ${timeoutMs}ms connecting to ${connectAuthority}`)
      this.emitError(err)
      try {
        this.socket?.destroy()
      } catch {
        // ignore
      }
      this.emitClose(1006, "timeout")
    }, timeoutMs)

    const clearTimer = () => clearTimeout(connectTimer)

    const beginWsHandshake = (transportSocket: net.Socket | tls.TLSSocket) => {
      this.socket = transportSocket
      const wsKey = crypto.randomBytes(16).toString("base64")
      this.expectedAccept = crypto
        .createHash("sha1")
        .update(`${wsKey}${WS_GUID}`)
        .digest("base64")

      transportSocket.on("error", (err) => {
        clearTimer()
        this.emitError(err as RelaySocketError)
        this.emitClose(1006, err.message)
      })
      transportSocket.on("close", () => {
        clearTimer()
        if (!this.handshakeDone && !this.errorNotified) {
          this.emitError(new Error(`Connection closed during WebSocket handshake with ${connectAuthority}`))
        }
        this.emitClose(1006, "closed")
      })
      transportSocket.on("data", (chunk: Buffer) => {
        this.handleData(chunk, clearTimer)
      })

      const reqPath = `${targetUrl.pathname || "/"}${targetUrl.search}`
      const hostHeader = targetUrl.port ? `${targetUrl.hostname}:${targetUrl.port}` : targetUrl.hostname
      const reqLines = [
        `GET ${reqPath} HTTP/1.1`,
        `Host: ${hostHeader}`,
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Key: ${wsKey}`,
        "Sec-WebSocket-Version: 13",
        "\r\n"
      ].join("\r\n")
      transportSocket.write(reqLines)
    }

    if (!proxyUrlStr) {
      if (isSecure) {
        const tlsSock = tls.connect(
          {
            host: targetUrl.hostname,
            port: targetPort,
            servername: targetUrl.hostname,
            ...tlsOptions
          },
          () => beginWsHandshake(tlsSock)
        )
        tlsSock.on("error", (err) => {
          clearTimer()
          this.emitError(err as RelaySocketError)
          this.emitClose(1006, err.message)
        })
      } else {
        const tcpSock = net.connect(targetPort, targetUrl.hostname, () => beginWsHandshake(tcpSock))
        tcpSock.on("error", (err) => {
          clearTimer()
          this.emitError(err as RelaySocketError)
          this.emitClose(1006, err.message)
        })
      }
      return
    }

    let proxyUrl: URL
    try {
      proxyUrl = new URL(proxyUrlStr)
    } catch {
      clearTimer()
      queueMicrotask(() => {
        this.emitError(makeProxyError("Invalid proxy URL configured in HTTPS_PROXY/HTTP_PROXY/ALL_PROXY"))
        this.emitClose(1006, "invalid proxy url")
      })
      return
    }
    if (proxyUrl.protocol !== "http:" && proxyUrl.protocol !== "https:") {
      clearTimer()
      queueMicrotask(() => {
        this.emitError(
          makeProxyError(
            `Unsupported proxy protocol '${proxyUrl.protocol}' for Nostr relay tunnel (use http:// or https://)`
          )
        )
        this.emitClose(1006, "unsupported proxy")
      })
      return
    }

    const proxyAuth = proxyAuthHeader(proxyUrl)
    const proxyPort = proxyUrl.port
      ? Number.parseInt(proxyUrl.port, 10)
      : proxyUrl.protocol === "https:"
        ? 443
        : 80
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
      ...(proxyUrl.protocol === "https:" ? tlsOptions : {})
    })

    connectReq.on("error", (err) => {
      clearTimer()
      this.emitError(makeProxyError(`HTTP proxy CONNECT to ${connectAuthority} failed: ${err.message}`))
      this.emitClose(1006, err.message)
    })

    connectReq.on("response", (proxyRes) => {
      clearTimer()
      proxyRes.resume()
      const status = proxyRes.statusCode ?? 0
      const reason = proxyRes.statusMessage ? ` ${proxyRes.statusMessage}` : ""
      this.emitError(
        makeProxyError(`HTTP proxy CONNECT to ${connectAuthority} failed with status ${status}${reason}`, status)
      )
      this.emitClose(1006, `proxy status ${status}`)
    })

    connectReq.on("connect", (proxyRes, rawSocket, head) => {
      const status = proxyRes.statusCode ?? 0
      if (status !== 200) {
        clearTimer()
        rawSocket.destroy()
        const reason = proxyRes.statusMessage ? ` ${proxyRes.statusMessage}` : ""
        this.emitError(
          makeProxyError(`HTTP proxy CONNECT to ${connectAuthority} failed with status ${status}${reason}`, status)
        )
        this.emitClose(1006, `proxy status ${status}`)
        return
      }
      if (head && head.length > 0) {
        rawSocket.unshift(head)
      }
      if (isSecure) {
        const tlsSock = tls.connect(
          {
            socket: rawSocket,
            servername: targetUrl.hostname,
            ...tlsOptions
          },
          () => beginWsHandshake(tlsSock)
        )
        tlsSock.on("error", (err) => {
          clearTimer()
          this.emitError(err as RelaySocketError)
          this.emitClose(1006, err.message)
        })
      } else {
        beginWsHandshake(rawSocket)
      }
    })

    connectReq.end()
  }

  private handleData(chunk: Buffer, clearTimer: () => void): void {
    this.recvBuf = this.recvBuf.length === 0 ? chunk : Buffer.concat([this.recvBuf, chunk])

    if (!this.handshakeDone) {
      const headerEnd = this.recvBuf.indexOf("\r\n\r\n")
      if (headerEnd === -1) return
      const headerText = this.recvBuf.subarray(0, headerEnd).toString("utf8")
      this.recvBuf = this.recvBuf.subarray(headerEnd + 4)
      clearTimer()

      const lines = headerText.split("\r\n")
      const statusLine = lines[0] ?? ""
      const statusMatch = /^HTTP\/\d\.\d\s+(\d{3})/.exec(statusLine)
      const statusCode = statusMatch ? Number.parseInt(statusMatch[1]!, 10) : 0
      if (statusCode !== 101) {
        this.emitError(new Error(`WebSocket upgrade failed: ${statusLine || "invalid HTTP response"}`))
        this.socket?.destroy()
        this.emitClose(1006, statusLine)
        return
      }
      let acceptHeader = ""
      for (const line of lines.slice(1)) {
        const idx = line.indexOf(":")
        if (idx === -1) continue
        if (line.slice(0, idx).trim().toLowerCase() === "sec-websocket-accept") {
          acceptHeader = line.slice(idx + 1).trim()
          break
        }
      }
      if (acceptHeader !== this.expectedAccept) {
        this.emitError(new Error("WebSocket handshake failed: Sec-WebSocket-Accept mismatch"))
        this.socket?.destroy()
        this.emitClose(1006, "bad accept")
        return
      }

      this.handshakeDone = true
      this.readyState = RELAY_WS_OPEN
      for (const fn of this.openHandlers) fn()
    }

    this.drainFrames()
  }

  private drainFrames(): void {
    while (this.recvBuf.length >= 2) {
      const b0 = this.recvBuf[0]!
      const b1 = this.recvBuf[1]!
      const fin = (b0 & 0x80) !== 0
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let payloadLen = b1 & 0x7f
      let offset = 2
      if (payloadLen === 126) {
        if (this.recvBuf.length < 4) return
        payloadLen = this.recvBuf.readUInt16BE(2)
        offset = 4
      } else if (payloadLen === 127) {
        if (this.recvBuf.length < 10) return
        payloadLen = Number(this.recvBuf.readBigUInt64BE(2))
        offset = 10
      }
      const maskLen = masked ? 4 : 0
      if (this.recvBuf.length < offset + maskLen + payloadLen) return

      let payload = this.recvBuf.subarray(offset + maskLen, offset + maskLen + payloadLen)
      if (masked) {
        const maskKey = this.recvBuf.subarray(offset, offset + 4)
        const unmasked = Buffer.allocUnsafe(payloadLen)
        for (let i = 0; i < payloadLen; i += 1) {
          unmasked[i] = payload[i]! ^ maskKey[i & 3]!
        }
        payload = unmasked
      }
      this.recvBuf = this.recvBuf.subarray(offset + maskLen + payloadLen)

      if (opcode === 0x8) {
        const closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1000
        const closeReason = payload.length > 2 ? payload.subarray(2).toString("utf8") : ""
        try {
          this.socket?.destroy()
        } catch {
          // ignore
        }
        this.emitClose(closeCode, closeReason)
        return
      }
      if (opcode === 0x9) {
        // Ping -> send masked Pong
        try {
          if (this.socket && !this.socket.destroyed) {
            this.socket.write(encodeClientFrame(0xA, payload))
          }
        } catch {
          // ignore
        }
        continue
      }
      if (opcode === 0xA) {
        // Pong -> ignore
        continue
      }

      if (opcode !== 0x0) {
        if (!fin) {
          this.fragOpcode = opcode
          this.fragChunks = [Buffer.from(payload)]
          continue
        }
        if (opcode === 0x1 || opcode === 0x2) {
          const text = payload.toString("utf8")
          for (const fn of this.messageHandlers) fn(text)
        }
      } else {
        this.fragChunks.push(Buffer.from(payload))
        if (fin) {
          const combined = Buffer.concat(this.fragChunks)
          const origOpcode = this.fragOpcode
          this.fragChunks = []
          this.fragOpcode = 0
          if (origOpcode === 0x1 || origOpcode === 0x2) {
            const text = combined.toString("utf8")
            for (const fn of this.messageHandlers) fn(text)
          }
        }
      }
    }
  }
}

export function openRelayWebSocket(
  relayUrl: string,
  options?: {
    readonly env?: Readonly<Record<string, string | undefined>> | undefined
    readonly timeoutMs?: number | undefined
  }
): RelaySocket {
  const env = options?.env ?? process.env
  const proxyUrl = selectRelayProxyUrl(relayUrl, env)
  const extraCas = loadExtraCaCerts(env)
  const timeoutMs = Math.max(1_000, options?.timeoutMs ?? 8_000)

  if (proxyUrl !== undefined || extraCas.length > 0) {
    return new TunneledRelayWebSocket(relayUrl, proxyUrl, extraCas, timeoutMs)
  }

  // Native WebSocket fast-path when no proxy and no custom CA apply
  let ws: WebSocket
  const openHandlers: Array<() => void> = []
  const messageHandlers: Array<(text: string) => void> = []
  const errorHandlers: Array<(err: RelaySocketError) => void> = []
  const closeHandlers: Array<(code: number, reason: string) => void> = []
  let closed = false

  try {
    ws = new WebSocket(relayUrl)
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err))
    queueMicrotask(() => {
      for (const fn of errorHandlers) fn(error)
      for (const fn of closeHandlers) fn(1006, error.message)
    })
    return {
      readyState: RELAY_WS_CLOSED,
      usingProxy: false,
      send() {
        throw error
      },
      close() {},
      onOpen(fn) {
        openHandlers.push(fn)
      },
      onMessage(fn) {
        messageHandlers.push(fn)
      },
      onError(fn) {
        errorHandlers.push(fn)
      },
      onClose(fn) {
        closeHandlers.push(fn)
      }
    }
  }

  ws.addEventListener("open", () => {
    for (const fn of openHandlers) fn()
  })
  ws.addEventListener("message", (ev) => {
    const text =
      typeof ev.data === "string" ? ev.data : Buffer.from(ev.data as ArrayBuffer).toString("utf8")
    for (const fn of messageHandlers) fn(text)
  })
  ws.addEventListener("error", (ev) => {
    const rawErr = (ev as unknown as { readonly error?: unknown; readonly message?: unknown })
    const msg =
      rawErr?.error instanceof Error
        ? rawErr.error.message
        : typeof rawErr?.message === "string" && rawErr.message.length > 0
          ? rawErr.message
          : `WebSocket connection failed to ${relayUrl}`
    const err = new Error(msg) as RelaySocketError
    for (const fn of errorHandlers) fn(err)
  })
  ws.addEventListener("close", (ev) => {
    if (closed) return
    closed = true
    for (const fn of closeHandlers) fn(ev.code ?? 1006, ev.reason ?? "")
  })

  return {
    get readyState() {
      return ws.readyState
    },
    usingProxy: false,
    send(data: string) {
      ws.send(data)
    },
    close(code?: number, reason?: string) {
      if (closed) return
      try {
        ws.close(code, reason)
      } catch {
        // ignore close races
      }
    },
    onOpen(fn) {
      openHandlers.push(fn)
    },
    onMessage(fn) {
      messageHandlers.push(fn)
    },
    onError(fn) {
      errorHandlers.push(fn)
    },
    onClose(fn) {
      closeHandlers.push(fn)
    }
  }
}
