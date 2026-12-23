/**
 * Blind TLS SNI Passthrough Relay & Local In-Process `node:tls` Client (`Wave D4`).
 *
 * Emulates and hardens `anomalyco/opentunnel` (`OPC-14`..`OPC-16`, `OT-01`..`OT-18`):
 * - Host generates ECDSA P-256 `private-key.pem` (`0600`) locally; key NEVER leaves host.
 * - Zero-dep ASN.1 DER PKCS-10 wildcard CSR builder (`<id>.<domain>` + `*.<id>.<domain>`).
 * - 64-bit random 16-hex CT-private subdomain route (`<route>.<id>.<domain>`).
 * - $O(N)$ non-consuming TLS `ClientHello` SNI peek (`<= 64 KiB`) on the blind relay edge.
 * - Local `tls.TLSSocket(..., { isServer: true })` termination with MANDATORY `OT-14`
 *   post-handshake `tlsSocket.servername === open.sni` verification BEFORE connecting
 *   to `127.0.0.1:<port>`.
 * - `OT-15` strict profile regex + atomic `0600` temp-fsync-rename credential writes.
 * - `OT-18` biased control-frame priority queue (`pong`/`ping`/`reset` ahead of data).
 *
 * Zero cloud domain literals; works with any self-hosted or configured relay origin.
 */
import crypto from "node:crypto"
import fs from "node:fs"
import http from "node:http"
import https from "node:https"
import net from "node:net"
import path from "node:path"
import { Duplex } from "node:stream"
import tls from "node:tls"

export const MAX_CLIENT_HELLO_PEEK_BYTES = 64 * 1024
export const MAX_TUNNEL_DATA_CHUNK_BYTES = 32 * 1024
export const TUNNEL_HIGH_WATER_BYTES = 1024 * 1024

const FRAME_OPEN = 0x01
const FRAME_DATA = 0x02
const FRAME_CLOSE = 0x03
const FRAME_PING = 0x04
const FRAME_PONG = 0x05
const FRAME_RESET = 0x06

export type TunnelpeekResult =
  | { readonly state: "need_more" }
  | { readonly state: "found"; readonly sni: string }
  | { readonly state: "no_sni" }
  | { readonly state: "invalid_tls" }

/**
 * $O(N)$ non-consuming TLS 1.2/1.3 `ClientHello` SNI parser (`OT-04`).
 */
export function peekTlsClientHelloSni(buf: Uint8Array): TunnelpeekResult {
  if (buf.byteLength > MAX_CLIENT_HELLO_PEEK_BYTES) {
    return { state: "invalid_tls" }
  }
  if (buf.byteLength < 5) return { state: "need_more" }
  if (buf[0] !== 0x16) return { state: "invalid_tls" } // TLS Handshake record

  // Coalesce contiguous TLS handshake record payloads
  const handshakeChunks: Array<Uint8Array> = []
  let offset = 0
  let totalHandshakeBytes = 0
  while (offset + 5 <= buf.byteLength) {
    const contentType = buf[offset]!
    if (contentType !== 0x16) break
    const recLen = (buf[offset + 3]! << 8) | buf[offset + 4]!
    if (recLen > 16_384 + 2048) return { state: "invalid_tls" }
    if (offset + 5 + recLen > buf.byteLength) {
      return { state: "need_more" }
    }
    const slice = buf.subarray(offset + 5, offset + 5 + recLen)
    handshakeChunks.push(slice)
    totalHandshakeBytes += slice.byteLength
    offset += 5 + recLen
    if (totalHandshakeBytes >= 4) {
      const firstChunk = handshakeChunks[0]!
      if (firstChunk.byteLength >= 4) {
        const msgLen = (firstChunk[1]! << 16) | (firstChunk[2]! << 8) | firstChunk[3]!
        if (totalHandshakeBytes >= 4 + msgLen) break
      }
    }
  }

  const hs = Buffer.concat(handshakeChunks)
  if (hs.byteLength < 4) return { state: "need_more" }
  if (hs[0] !== 0x01) return { state: "invalid_tls" } // ClientHello
  const bodyLen = (hs[1]! << 16) | (hs[2]! << 8) | hs[3]!
  if (hs.byteLength < 4 + bodyLen) return { state: "need_more" }

  let p = 4
  const end = 4 + bodyLen
  if (p + 2 + 32 + 1 > end) return { state: "invalid_tls" }
  p += 2 + 32 // client_version + random
  const sessionIdLen = hs[p]!
  p += 1 + sessionIdLen
  if (p + 2 > end) return { state: "invalid_tls" }
  const cipherSuitesLen = (hs[p]! << 8) | hs[p + 1]!
  p += 2 + cipherSuitesLen
  if (p + 1 > end) return { state: "invalid_tls" }
  const compMethodsLen = hs[p]!
  p += 1 + compMethodsLen
  if (p === end) return { state: "no_sni" }
  if (p + 2 > end) return { state: "invalid_tls" }
  const extensionsLen = (hs[p]! << 8) | hs[p + 1]!
  p += 2
  if (p + extensionsLen > end) return { state: "invalid_tls" }
  const extEnd = p + extensionsLen

  while (p + 4 <= extEnd) {
    const extType = (hs[p]! << 8) | hs[p + 1]!
    const extLen = (hs[p + 2]! << 8) | hs[p + 3]!
    p += 4
    if (p + extLen > extEnd) return { state: "invalid_tls" }
    if (extType === 0x0000) {
      // server_name extension
      if (extLen < 2) return { state: "invalid_tls" }
      const listLen = (hs[p]! << 8) | hs[p + 1]!
      if (2 + listLen > extLen) return { state: "invalid_tls" }
      let q = p + 2
      const listEnd = q + listLen
      while (q + 3 <= listEnd) {
        const nameType = hs[q]!
        const nameLen = (hs[q + 1]! << 8) | hs[q + 2]!
        q += 3
        if (q + nameLen > listEnd) return { state: "invalid_tls" }
        if (nameType === 0x00 && nameLen > 0) {
          const rawSni = hs.subarray(q, q + nameLen).toString("ascii").trim().toLowerCase()
          if (!/^[a-z0-9.-]+$/.test(rawSni)) return { state: "invalid_tls" }
          return { state: "found", sni: rawSni }
        }
        q += nameLen
      }
      return { state: "no_sni" }
    }
    p += extLen
  }
  return { state: "no_sni" }
}

export function isValidTunnelProfile(profile: string): boolean {
  return /^[a-z0-9][a-z0-9_-]{0,62}$/.test(profile)
}

export function isValidTunnelId(id: string): boolean {
  return /^[a-z0-9]{6,32}$/.test(id)
}

export function mintCtPrivateRouteHex(): string {
  return crypto.randomBytes(8).toString("hex")
}

// Minimal ASN.1 DER helpers for zero-dep PKCS-10 CSR generation (`OT-12`).
function derLength(len: number): Buffer {
  if (len < 0x80) return Buffer.from([len])
  const bytes: Array<number> = []
  let rem = len
  while (rem > 0) {
    bytes.unshift(rem & 0xff)
    rem >>= 8
  }
  return Buffer.from([0x80 | bytes.length, ...bytes])
}

function derTag(tag: number, content: Uint8Array): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.byteLength), Buffer.from(content)])
}

function derSeq(items: ReadonlyArray<Uint8Array>): Buffer {
  return derTag(0x30, Buffer.concat(items.map((i) => Buffer.from(i))))
}

function derSet(items: ReadonlyArray<Uint8Array>): Buffer {
  return derTag(0x31, Buffer.concat(items.map((i) => Buffer.from(i))))
}

function derOid(oidBytes: ReadonlyArray<number>): Buffer {
  return derTag(0x06, Buffer.from(oidBytes))
}

function derUtf8String(str: string): Buffer {
  return derTag(0x0c, Buffer.from(str, "utf8"))
}

/**
 * Generates an ECDSA P-256 private key (`PKCS#8` PEM, `0600` local-only) and a
 * RFC 2986 PKCS-10 DER CSR with `CN = <id>.<domain>` and SANs `<id>.<domain>` +
 * `*.<id>.<domain>` (`OT-01`).
 */
export function generateTunnelKeyAndCsr(options: {
  readonly tunnelId: string
  readonly baseDomain: string
}): {
  readonly privateKeyPem: string
  readonly publicKeySpkiDer: Buffer
  readonly csrDer: Buffer
  readonly csrPem: string
} {
  if (!isValidTunnelId(options.tunnelId)) {
    throw new Error(`Invalid tunnelId '${options.tunnelId}'`)
  }
  const apexHost = `${options.tunnelId}.${options.baseDomain}`.toLowerCase()
  const wildcardHost = `*.${apexHost}`

  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    paramEncoding: "named"
  })
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString()
  const spkiDer = Buffer.from(publicKey.export({ type: "spki", format: "der" }))

  // Subject: CN = apexHost (OID 2.5.4.3 = 55 04 03)
  const cnAttr = derSeq([derOid([0x55, 0x04, 0x03]), derUtf8String(apexHost)])
  const subject = derSeq([derSet([cnAttr])])

  // extensionRequest (1.2.840.113549.1.9.14 = 2a 86 48 86 f7 0d 01 09 0e) -> subjectAltName (2.5.29.17 = 55 1d 11)
  const sanNames = derSeq([
    derTag(0x82, Buffer.from(apexHost, "ascii")),
    derTag(0x82, Buffer.from(wildcardHost, "ascii"))
  ])
  const sanExt = derSeq([derOid([0x55, 0x1d, 0x11]), derTag(0x04, sanNames)])
  const extReqAttr = derSeq([
    derOid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x09, 0x0e]),
    derSet([derSeq([sanExt])])
  ])
  const attributes = derTag(0xa0, extReqAttr)
  const version0 = Buffer.from([0x02, 0x01, 0x00])
  const certReqInfo = derSeq([version0, subject, spkiDer, attributes])

  // Sign CertificationRequestInfo with ecdsa-with-SHA256 (1.2.840.10045.4.3.2 = 2a 86 48 ce 3d 04 03 02)
  const sigDer = crypto.sign("sha256", certReqInfo, privateKey)
  const sigAlg = derSeq([derOid([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])])
  const bitString = derTag(0x03, Buffer.concat([Buffer.from([0x00]), sigDer]))
  const csrDer = derSeq([certReqInfo, sigAlg, bitString])
  const b64 = csrDer.toString("base64").replace(/(.{64})/g, "$1\n").trim()
  const csrPem = `-----BEGIN CERTIFICATE REQUEST-----\n${b64}\n-----END CERTIFICATE REQUEST-----\n`

  return { privateKeyPem, publicKeySpkiDer: spkiDer, csrDer, csrPem }
}

export interface StoredTunnelCredentials {
  readonly tunnelId: string
  readonly baseDomain: string
  readonly relayToken: string
  readonly privateKeyPem: string
  readonly certificatePem: string
}

function writeAtomic0600Sync(targetPath: string, content: string): void {
  const tmpPath = `${targetPath}.tmp.${process.pid}.${crypto.randomBytes(4).toString("hex")}`
  const fd = fs.openSync(tmpPath, "w", 0o600)
  try {
    fs.writeFileSync(fd, content, "utf8")
    try {
      fs.fchmodSync(fd, 0o600)
    } catch {
      // Ignore on non-POSIX
    }
    fs.fsyncSync(fd)
  } finally {
    fs.closeSync(fd)
  }
  fs.renameSync(tmpPath, targetPath)
  try {
    fs.chmodSync(targetPath, 0o600)
  } catch {
    // Ignore on non-POSIX
  }
}

/**
 * Fixes `OT-15a` (profile path traversal) & `OT-15b` (non-atomic `Promise.all` writes):
 * validates `profile` strictly and writes `tunnel.json` strictly LAST via `tmp -> fsync -> rename`.
 */
export function saveTunnelCredentialsAtomicSync(
  dataRoot: string,
  profile: string,
  creds: StoredTunnelCredentials
): string {
  if (!isValidTunnelProfile(profile)) {
    throw new Error(`Invalid tunnel profile '${profile}'`)
  }
  const resolvedRoot = path.resolve(dataRoot)
  const profileDir = path.resolve(resolvedRoot, profile)
  if (!profileDir.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`Refusing path traversal outside tunnel dataRoot: '${profile}'`)
  }
  fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(profileDir, 0o700)
  } catch {
    // Ignore on non-POSIX
  }

  writeAtomic0600Sync(path.join(profileDir, "private-key.pem"), creds.privateKeyPem)
  writeAtomic0600Sync(path.join(profileDir, "certificate.pem"), creds.certificatePem)
  writeAtomic0600Sync(path.join(profileDir, "token"), `${creds.relayToken}\n`)
  // Write `tunnel.json` strictly LAST so readers never observe half-written PEMs (`OT-15b`).
  writeAtomic0600Sync(
    path.join(profileDir, "tunnel.json"),
    JSON.stringify({ tunnelId: creds.tunnelId, baseDomain: creds.baseDomain }, null, 2)
  )
  return profileDir
}

/**
 * Fixes `OT-14`: verifies post-handshake inner TLS `ClientHello` SNI matches the relay's
 * `Open.sni` AND our active claimed route hostname BEFORE dialing `127.0.0.1:<port>`.
 */
export function verifyPostHandshakeTunnelSni(options: {
  readonly negotiatedSni: string | null | undefined
  readonly openFrameSni: string
  readonly expectedRouteHostname: string
}): boolean {
  if (!options.negotiatedSni) return false
  const neg = options.negotiatedSni.trim().toLowerCase()
  const open = options.openFrameSni.trim().toLowerCase()
  const exp = options.expectedRouteHostname.trim().toLowerCase()
  return neg.length > 0 && neg === open && neg === exp
}

export interface TunnelWireFrame {
  readonly type: number
  readonly connId: number
  readonly payload: Buffer
}

export function encodeTunnelFrame(frame: TunnelWireFrame): Buffer {
  const hdr = Buffer.allocUnsafe(9)
  hdr[0] = frame.type & 0xff
  hdr.writeUInt32BE(frame.connId >>> 0, 1)
  hdr.writeUInt32BE(frame.payload.byteLength >>> 0, 5)
  return Buffer.concat([hdr, frame.payload])
}

/**
 * Fixes `OT-18`: biased priority queue ensuring `pong`/`ping`/`reset` control frames
 * never queue behind `1 MiB+` of stalled data frames.
 */
export class PriorityTunnelFrameQueue {
  private readonly controlQueue: Array<Buffer> = []
  private readonly dataQueue: Array<Buffer> = []
  private bufferedDataBytes = 0

  enqueueControl(frame: TunnelWireFrame): void {
    this.controlQueue.push(encodeTunnelFrame(frame))
  }

  enqueueData(frame: TunnelWireFrame): boolean {
    const encoded = encodeTunnelFrame(frame)
    if (this.bufferedDataBytes + encoded.byteLength > TUNNEL_HIGH_WATER_BYTES) {
      return false
    }
    this.dataQueue.push(encoded)
    this.bufferedDataBytes += encoded.byteLength
    return true
  }

  dequeueNext(): Buffer | undefined {
    if (this.controlQueue.length > 0) {
      return this.controlQueue.shift()
    }
    const next = this.dataQueue.shift()
    if (next) {
      this.bufferedDataBytes -= next.byteLength
    }
    return next
  }

  get pendingControlCount(): number {
    return this.controlQueue.length
  }

  get pendingDataBytes(): number {
    return this.bufferedDataBytes
  }
}

class FrameDecoder {
  private buf: Buffer = Buffer.alloc(0)
  push(chunk: Buffer): ReadonlyArray<TunnelWireFrame> {
    this.buf = this.buf.byteLength === 0 ? chunk : Buffer.concat([this.buf, chunk])
    const out: Array<TunnelWireFrame> = []
    while (this.buf.byteLength >= 9) {
      const type = this.buf[0]!
      const connId = this.buf.readUInt32BE(1)
      const len = this.buf.readUInt32BE(5)
      if (len > MAX_CLIENT_HELLO_PEEK_BYTES * 2) {
        throw new Error(`Oversized tunnel frame: ${len}`)
      }
      if (this.buf.byteLength < 9 + len) break
      const payload = this.buf.subarray(9, 9 + len)
      this.buf = this.buf.subarray(9 + len)
      out.push({ type, connId, payload })
    }
    return out
  }
}

export interface StartedBlindTlsRelay {
  readonly tlsPort: number
  readonly bridgePort: number
  readonly activeRouteCount: () => number
  readonly close: () => Promise<void>
}

export interface BlindTlsRelayBridgeAuthInfo {
  readonly routeHost: string
  readonly authorizationHeader: string | undefined
  readonly remoteIp: string
}

export interface StartBlindTlsRelayOptions {
  readonly bindHost?: string | undefined
  readonly tlsPort?: number | undefined
  readonly bridgePort?: number | undefined
  readonly relaySecret?: string | undefined
  readonly bridgeTls?:
    | { readonly keyPem: string; readonly certPem: string }
    | (() => { readonly keyPem: string; readonly certPem: string })
    | undefined
  readonly controlHandler?:
    | ((req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>)
    | undefined
  readonly authorizeBridgeUpgrade?:
    | ((info: BlindTlsRelayBridgeAuthInfo) => boolean | Promise<boolean>)
    | undefined
  readonly onBridgeConnected?: ((routeHost: string) => void | Promise<void>) | undefined
  readonly onBridgeDisconnected?: ((routeHost: string) => void) | undefined
  readonly maxRegistrationsPerIpPerWindow?: number | undefined
  readonly rateLimitWindowMs?: number | undefined
  readonly maxStreamsPerRoute?: number | undefined
  readonly streamIdleTimeoutMs?: number | undefined
  readonly tamperOpenSni?: ((realSni: string) => string) | undefined
}

function normalizeRemoteIp(rawIp: string | undefined): string {
  if (!rawIp) return "unknown"
  const trimmed = rawIp.trim()
  return trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed
}

/**
 * Blind TLS SNI Relay Server:
 * - Accepts bridge upgrades on `bridgePort` (`GET /bridge?host=<routeHost>`).
 * - Accepts raw TLS connections on `tlsPort`, peeks ONLY `ClientHello` SNI (`0` private keys,
 *   `0` TLS decryption, `0` payload logging!), and multiplexes encrypted TLS bytes over the
 *   matching bridge socket.
 * - Enforces per-IP registration rate limits, max multiplexed streams per route, and idle
 *   stream eviction.
 * - Optional `tamperOpenSni` hook exists strictly for adversarial `OT-14` unit tests.
 */
export async function startBlindTlsRelay(
  options?: StartBlindTlsRelayOptions
): Promise<StartedBlindTlsRelay> {
  const bindHost = options?.bindHost?.trim() || "127.0.0.1"
  const maxRegsPerWindow = Math.max(1, options?.maxRegistrationsPerIpPerWindow ?? 60)
  const rateWindowMs = Math.max(1_000, options?.rateLimitWindowMs ?? 60_000)
  const maxStreamsPerRoute = Math.max(1, options?.maxStreamsPerRoute ?? 128)
  const streamIdleTimeoutMs = Math.max(1_000, options?.streamIdleTimeoutMs ?? 120_000)

  const ipRegistrationBuckets = new Map<string, { count: number; resetAtMs: number }>()
  const allowIpRegistration = (ip: string): boolean => {
    const now = Date.now()
    if (ipRegistrationBuckets.size > 4096) {
      for (const [k, v] of ipRegistrationBuckets.entries()) {
        if (v.resetAtMs <= now) ipRegistrationBuckets.delete(k)
      }
    }
    const existing = ipRegistrationBuckets.get(ip)
    if (!existing || existing.resetAtMs <= now) {
      ipRegistrationBuckets.set(ip, { count: 1, resetAtMs: now + rateWindowMs })
      return true
    }
    if (existing.count >= maxRegsPerWindow) {
      return false
    }
    existing.count += 1
    return true
  }

  const bridges = new Map<
    string,
    {
      readonly socket: Duplex
      readonly outQueue: PriorityTunnelFrameQueue
      readonly flushOut: () => void
      readonly visitors: Map<number, net.Socket>
      nextConnId: number
    }
  >()

  const defaultControlHandler = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    if (options?.controlHandler) {
      void Promise.resolve(options.controlHandler(req, res)).catch(() => {
        if (!res.headersSent && !res.destroyed) {
          res.writeHead(500, { "content-type": "application/json" })
          res.end(JSON.stringify({ error: "Internal Server Error" }))
        }
      })
      return
    }
    res.writeHead(426, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: "Upgrade Required" }))
  }

  const bridgeServer: http.Server | https.Server = options?.bridgeTls
    ? https.createServer(
        typeof options.bridgeTls === "function"
          ? {
              SNICallback: (_servername, cb) => {
                try {
                  const pair = (
                    options.bridgeTls as () => { readonly keyPem: string; readonly certPem: string }
                  )()
                  cb(null, tls.createSecureContext({ key: pair.keyPem, cert: pair.certPem }))
                } catch (err) {
                  cb(err instanceof Error ? err : new Error(String(err)))
                }
              }
            }
          : {
              key: options.bridgeTls.keyPem,
              cert: options.bridgeTls.certPem
            },
        defaultControlHandler
      )
    : http.createServer(defaultControlHandler)

  bridgeServer.on("upgrade", (req, socket, head) => {
    void (async () => {
      const remoteIp = normalizeRemoteIp(req.socket.remoteAddress)
      if (!allowIpRegistration(remoteIp)) {
        socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n")
        socket.destroy()
        return
      }
      const url = new URL(req.url ?? "/", "http://127.0.0.1")
      if (url.pathname !== "/bridge") {
        socket.write("HTTP/1.1 404 Not Found\r\n\r\n")
        socket.destroy()
        return
      }
      const routeHost = (url.searchParams.get("host") ?? "").trim().toLowerCase()
      const authHeader =
        typeof req.headers["authorization"] === "string" ? req.headers["authorization"] : undefined
      if (!routeHost || routeHost.length > 253 || !/^[a-z0-9.-]+$/.test(routeHost)) {
        socket.write("HTTP/1.1 400 Bad Request\r\n\r\n")
        socket.destroy()
        return
      }
      if (options?.authorizeBridgeUpgrade) {
        let allowed = false
        try {
          allowed = await options.authorizeBridgeUpgrade({
            routeHost,
            authorizationHeader: authHeader,
            remoteIp
          })
        } catch {
          allowed = false
        }
        if (!allowed) {
          socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n")
          socket.destroy()
          return
        }
      } else if (options?.relaySecret) {
        if ((authHeader ?? "") !== `Bearer ${options.relaySecret}`) {
          socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n")
          socket.destroy()
          return
        }
      }

      // Replace any stale bridge socket for the same routeHost cleanly
      const prev = bridges.get(routeHost)
      if (prev && prev.socket !== socket) {
        bridges.delete(routeHost)
        for (const v of prev.visitors.values()) {
          v.destroy()
        }
        prev.visitors.clear()
        prev.socket.destroy()
      }

      if (options?.onBridgeConnected) {
        try {
          await options.onBridgeConnected(routeHost)
        } catch {
          // Best-effort hook (e.g. dynamic DNS upsert) before completing upgrade
        }
      }

      if (socket.destroyed) return

      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\n" +
          "Upgrade: psionic-blind-tls\r\n" +
          "Connection: Upgrade\r\n\r\n"
      )
      const outQueue = new PriorityTunnelFrameQueue()
      let drainRegistered = false
      const flushOut = (): void => {
        while (!socket.destroyed) {
          const next = outQueue.dequeueNext()
          if (!next) break
          const ok = socket.write(next)
          if (!ok) {
            if (!drainRegistered) {
              drainRegistered = true
              socket.once("drain", () => {
                drainRegistered = false
                flushOut()
              })
            }
            break
          }
        }
      }

      const entry = {
        socket,
        outQueue,
        flushOut,
        visitors: new Map<number, net.Socket>(),
        nextConnId: 1
      }
      bridges.set(routeHost, entry)
      const decoder = new FrameDecoder()

      const handleChunk = (chunk: Buffer): void => {
        let frames: ReadonlyArray<TunnelWireFrame>
        try {
          frames = decoder.push(chunk)
        } catch {
          socket.destroy()
          return
        }
        for (const f of frames) {
          if (f.type === FRAME_PING) {
            outQueue.enqueueControl({ type: FRAME_PONG, connId: 0, payload: f.payload })
            flushOut()
            continue
          }
          if (f.type === FRAME_PONG) continue
          const visitor = entry.visitors.get(f.connId)
          if (!visitor) continue
          if (f.type === FRAME_DATA) {
            if (!visitor.destroyed) {
              visitor.write(f.payload)
            }
          } else if (f.type === FRAME_CLOSE || f.type === FRAME_RESET) {
            entry.visitors.delete(f.connId)
            visitor.destroy()
          }
        }
      }

      if (head.byteLength > 0) handleChunk(head)
      socket.on("data", handleChunk)
      socket.on("close", () => {
        if (bridges.get(routeHost) === entry) {
          bridges.delete(routeHost)
          options?.onBridgeDisconnected?.(routeHost)
        }
        for (const v of entry.visitors.values()) {
          v.destroy()
        }
        entry.visitors.clear()
      })
      socket.on("error", () => socket.destroy())
    })()
  })

  const tlsEdge = net.createServer((visitor) => {
    let peekBuf: Buffer = Buffer.alloc(0)
    let routed = false
    const timer = setTimeout(() => {
      if (!routed) visitor.destroy()
    }, 10_000)
    timer.unref()

    const onVisitorData = (chunk: Buffer): void => {
      peekBuf = peekBuf.byteLength === 0 ? Buffer.from(chunk) : Buffer.concat([peekBuf, chunk])
      const res = peekTlsClientHelloSni(peekBuf)
      if (res.state === "need_more") return
      visitor.off("data", onVisitorData)
      clearTimeout(timer)
      if (res.state !== "found") {
        visitor.destroy()
        return
      }
      const bridge = bridges.get(res.sni)
      if (!bridge || bridge.socket.destroyed || bridge.visitors.size >= maxStreamsPerRoute) {
        visitor.destroy()
        return
      }
      routed = true
      const connId = bridge.nextConnId++
      bridge.visitors.set(connId, visitor)

      const cleanup = (): void => {
        if (bridge.visitors.delete(connId) && !bridge.socket.destroyed) {
          bridge.outQueue.enqueueControl({ type: FRAME_CLOSE, connId, payload: Buffer.alloc(0) })
          bridge.flushOut()
        }
      }

      visitor.setTimeout(streamIdleTimeoutMs, () => {
        cleanup()
        visitor.destroy()
      })

      const wireOpenSni = options?.tamperOpenSni ? options.tamperOpenSni(res.sni) : res.sni
      bridge.outQueue.enqueueControl({
        type: FRAME_OPEN,
        connId,
        payload: Buffer.from(JSON.stringify({ sni: wireOpenSni }), "utf8")
      })
      for (let off = 0; off < peekBuf.byteLength; off += MAX_TUNNEL_DATA_CHUNK_BYTES) {
        if (
          !bridge.outQueue.enqueueData({
            type: FRAME_DATA,
            connId,
            payload: peekBuf.subarray(off, off + MAX_TUNNEL_DATA_CHUNK_BYTES)
          })
        ) {
          cleanup()
          visitor.destroy()
          return
        }
      }
      peekBuf = Buffer.alloc(0)
      bridge.flushOut()

      visitor.on("data", (c: Buffer) => {
        for (let off = 0; off < c.byteLength; off += MAX_TUNNEL_DATA_CHUNK_BYTES) {
          if (
            !bridge.outQueue.enqueueData({
              type: FRAME_DATA,
              connId,
              payload: c.subarray(off, off + MAX_TUNNEL_DATA_CHUNK_BYTES)
            })
          ) {
            cleanup()
            visitor.destroy()
            return
          }
        }
        bridge.flushOut()
      })
      visitor.on("close", cleanup)
      visitor.on("error", () => {
        cleanup()
        visitor.destroy()
      })
    }

    visitor.on("data", onVisitorData)
    visitor.on("error", () => visitor.destroy())
  })

  await new Promise<void>((resolve, reject) => {
    bridgeServer.once("error", reject)
    bridgeServer.listen(options?.bridgePort ?? 0, bindHost, () => resolve())
  })
  await new Promise<void>((resolve, reject) => {
    tlsEdge.once("error", reject)
    tlsEdge.listen(options?.tlsPort ?? 0, bindHost, () => resolve())
  })

  const bridgeAddr = bridgeServer.address() as net.AddressInfo
  const tlsAddr = tlsEdge.address() as net.AddressInfo

  return {
    tlsPort: tlsAddr.port,
    bridgePort: bridgeAddr.port,
    activeRouteCount: () => bridges.size,
    close: async () => {
      for (const b of bridges.values()) {
        for (const v of b.visitors.values()) {
          v.destroy()
        }
        b.visitors.clear()
        b.socket.destroy()
      }
      bridges.clear()
      await Promise.all([
        new Promise<void>((r) => bridgeServer.close(() => r())),
        new Promise<void>((r) => tlsEdge.close(() => r()))
      ])
    }
  }
}

export interface ConnectedBlindTlsTunnel {
  readonly routeHostname: string
  readonly rejectedSniMismatchCount: () => number
  readonly close: () => Promise<void>
}

/**
 * Host-side Blind TLS Tunnel Client:
 * - Connects outbound to `bridgeHost:bridgePort`, terminates TLS 1.3 IN-PROCESS using
 *   the host's local `privateKeyPem` + `certificatePem`, verifies `OT-14` inner SNI
 *   before dialing `127.0.0.1:<localTargetPort>`, and drains via `PriorityTunnelFrameQueue`.
 */
export async function connectBlindTlsTunnelClient(options: {
  readonly bridgeHost: string
  readonly bridgePort: number
  readonly routeHostname: string
  readonly localTargetPort: number
  readonly privateKeyPem: string
  readonly certificatePem: string
  readonly relaySecret?: string | undefined
  readonly bridgeTls?: boolean | undefined
  readonly bridgeServername?: string | undefined
  readonly bridgeCaPem?: string | undefined
  readonly pingIntervalMs?: number | undefined
  readonly onDisconnect?: ((error?: Error) => void) | undefined
}): Promise<ConnectedBlindTlsTunnel> {
  const expectedHost = options.routeHostname.trim().toLowerCase()
  const outQueue = new PriorityTunnelFrameQueue()
  let sniMismatchRejections = 0
  let closedExplicitly = false

  const bridgeSock = await new Promise<net.Socket>((resolve, reject) => {
    const reqHeaders: Record<string, string> = {
      Connection: "Upgrade",
      Upgrade: "psionic-blind-tls",
      ...(options.relaySecret ? { Authorization: `Bearer ${options.relaySecret}` } : {})
    }
    const req = options.bridgeTls
      ? https.request({
          host: options.bridgeHost,
          port: options.bridgePort,
          servername: options.bridgeServername ?? options.bridgeHost,
          ...(options.bridgeCaPem ? { ca: options.bridgeCaPem } : {}),
          path: `/bridge?host=${encodeURIComponent(expectedHost)}`,
          headers: reqHeaders
        })
      : http.request({
          host: options.bridgeHost,
          port: options.bridgePort,
          path: `/bridge?host=${encodeURIComponent(expectedHost)}`,
          headers: reqHeaders
        })
    req.setTimeout(15_000, () => {
      req.destroy(new Error("Bridge upgrade timed out"))
    })
    req.once("upgrade", (_res, sock, head) => {
      req.setTimeout(0)
      sock.setKeepAlive(true, 15_000)
      if (head.byteLength > 0) sock.unshift(head)
      resolve(sock)
    })
    req.once("response", (res) => {
      reject(new Error(`Bridge rejected upgrade with HTTP ${res.statusCode}`))
    })
    req.once("error", reject)
    req.end()
  })

  const flushOut = (): void => {
    while (!bridgeSock.destroyed) {
      const next = outQueue.dequeueNext()
      if (!next) break
      const ok = bridgeSock.write(next)
      if (!ok) {
        bridgeSock.once("drain", flushOut)
        break
      }
    }
  }

  const streams = new Map<number, Duplex>()
  const decoder = new FrameDecoder()
  const secureCtx = tls.createSecureContext({
    key: options.privateKeyPem,
    cert: options.certificatePem
  })

  let lastPongAtMs = Date.now()
  const pingIntervalMs = Math.max(1_000, options.pingIntervalMs ?? 25_000)
  const pingTimer = setInterval(() => {
    if (bridgeSock.destroyed) return
    if (Date.now() - lastPongAtMs > pingIntervalMs * 3) {
      bridgeSock.destroy(new Error("Blind TLS bridge ping timeout"))
      return
    }
    outQueue.enqueueControl({
      type: FRAME_PING,
      connId: 0,
      payload: Buffer.from(String(Date.now()), "ascii")
    })
    flushOut()
  }, pingIntervalMs)
  pingTimer.unref()

  bridgeSock.on("data", (chunk: Buffer) => {
    let frames: ReadonlyArray<TunnelWireFrame>
    try {
      frames = decoder.push(chunk)
    } catch {
      bridgeSock.destroy()
      return
    }
    for (const f of frames) {
      if (f.type === FRAME_PING) {
        lastPongAtMs = Date.now()
        outQueue.enqueueControl({ type: FRAME_PONG, connId: 0, payload: f.payload })
        flushOut()
        continue
      }
      if (f.type === FRAME_PONG) {
        lastPongAtMs = Date.now()
        continue
      }
      if (f.type === FRAME_OPEN) {
        let openSni = ""
        try {
          const parsed = JSON.parse(f.payload.toString("utf8")) as { sni?: string }
          openSni = parsed.sni ?? ""
        } catch {
          outQueue.enqueueControl({ type: FRAME_RESET, connId: f.connId, payload: Buffer.alloc(0) })
          flushOut()
          continue
        }

        const rawDuplex = new Duplex({
          read() {},
          write(c: Buffer, _enc, cb) {
            for (let off = 0; off < c.byteLength; off += MAX_TUNNEL_DATA_CHUNK_BYTES) {
              outQueue.enqueueData({
                type: FRAME_DATA,
                connId: f.connId,
                payload: c.subarray(off, off + MAX_TUNNEL_DATA_CHUNK_BYTES)
              })
            }
            flushOut()
            cb()
          },
          final(cb) {
            outQueue.enqueueControl({ type: FRAME_CLOSE, connId: f.connId, payload: Buffer.alloc(0) })
            flushOut()
            cb()
          }
        })
        streams.set(f.connId, rawDuplex)

        const tlsSock = new tls.TLSSocket(rawDuplex, {
          isServer: true,
          secureContext: secureCtx,
          ALPNProtocols: ["http/1.1"]
        })
        tlsSock.pause()

        tlsSock.once("secure", () => {
          const negotiatedSni = (tlsSock as unknown as { servername?: string | null }).servername
          if (
            !verifyPostHandshakeTunnelSni({
              negotiatedSni,
              openFrameSni: openSni,
              expectedRouteHostname: expectedHost
            })
          ) {
            sniMismatchRejections += 1
            streams.delete(f.connId)
            tlsSock.destroy()
            outQueue.enqueueControl({
              type: FRAME_RESET,
              connId: f.connId,
              payload: Buffer.alloc(0)
            })
            flushOut()
            return
          }

          const localSock = net.connect(options.localTargetPort, "127.0.0.1", () => {
            tlsSock.pipe(localSock)
            localSock.pipe(tlsSock)
            tlsSock.resume()
          })
          localSock.on("error", () => tlsSock.destroy())
          tlsSock.on("close", () => localSock.destroy())
        })
        tlsSock.on("error", () => {
          streams.delete(f.connId)
          outQueue.enqueueControl({ type: FRAME_RESET, connId: f.connId, payload: Buffer.alloc(0) })
          flushOut()
        })
      } else if (f.type === FRAME_DATA) {
        streams.get(f.connId)?.push(f.payload)
      } else if (f.type === FRAME_CLOSE || f.type === FRAME_RESET) {
        const s = streams.get(f.connId)
        if (s) {
          streams.delete(f.connId)
          s.push(null)
          s.destroy()
        }
      }
    }
  })

  let disconnectNotified = false
  const notifyDisconnect = (err?: Error): void => {
    clearInterval(pingTimer)
    if (closedExplicitly || disconnectNotified) return
    disconnectNotified = true
    for (const s of streams.values()) {
      s.destroy()
    }
    streams.clear()
    options.onDisconnect?.(err)
  }
  bridgeSock.once("error", (err) => notifyDisconnect(err))
  bridgeSock.once("close", () => notifyDisconnect())

  return {
    routeHostname: expectedHost,
    rejectedSniMismatchCount: () => sniMismatchRejections,
    close: async () => {
      closedExplicitly = true
      clearInterval(pingTimer)
      for (const s of streams.values()) {
        s.destroy()
      }
      streams.clear()
      bridgeSock.destroy()
    }
  }
}

export const DEFAULT_TUNNEL_RENEWAL_LEAD_MS = 14 * 24 * 60 * 60 * 1000 // 14 days

export interface PersistedRemoteTunnelRecord {
  readonly schemaVersion: 1
  readonly routeId: string
  readonly subId: string
  readonly baseDomain: string
  readonly apexHostname: string
  readonly routeHostname: string
  readonly publicUrl: string
  readonly controlOrigin: string
  readonly bridgeHost: string
  readonly bridgePort: number
  readonly bridgeTls: boolean
  readonly relayToken: string
  readonly privateKeyPem: string
  readonly certificatePem: string
  readonly issuedAt: string
  readonly expiresAt: string
}

export interface RemoteTunnelEndpointConfig {
  readonly baseDomain: string
  readonly controlOrigin: string
  readonly bridgeHost: string
  readonly bridgePort: number
  readonly bridgeTls: boolean
  readonly bridgeCaPem?: string | undefined
}

export function loadPersistedRemoteTunnelSync(
  stateDir: string
): PersistedRemoteTunnelRecord | undefined {
  try {
    const filePath = path.join(path.resolve(stateDir), "tunnel.json")
    if (!fs.existsSync(filePath)) return undefined
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<PersistedRemoteTunnelRecord>
    if (
      parsed.schemaVersion !== 1 ||
      typeof parsed.routeId !== "string" ||
      typeof parsed.subId !== "string" ||
      typeof parsed.baseDomain !== "string" ||
      typeof parsed.routeHostname !== "string" ||
      typeof parsed.publicUrl !== "string" ||
      typeof parsed.relayToken !== "string" ||
      typeof parsed.privateKeyPem !== "string" ||
      typeof parsed.certificatePem !== "string" ||
      typeof parsed.expiresAt !== "string"
    ) {
      return undefined
    }
    const privKey = crypto.createPrivateKey(parsed.privateKeyPem)
    const x509 = new crypto.X509Certificate(parsed.certificatePem)
    if (!x509.checkPrivateKey(privKey)) {
      return undefined
    }
    try {
      fs.chmodSync(filePath, 0o600)
    } catch {
      // Ignore on non-POSIX
    }
    return parsed as PersistedRemoteTunnelRecord
  } catch {
    return undefined
  }
}

export function savePersistedRemoteTunnelSync(
  stateDir: string,
  record: PersistedRemoteTunnelRecord
): string {
  const resolvedDir = path.resolve(stateDir)
  fs.mkdirSync(resolvedDir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(resolvedDir, 0o700)
  } catch {
    // Ignore on non-POSIX
  }
  const targetPath = path.join(resolvedDir, "tunnel.json")
  writeAtomic0600Sync(targetPath, `${JSON.stringify(record, null, 2)}\n`)
  return targetPath
}

export function shouldRenewRemoteTunnelRecord(
  record: PersistedRemoteTunnelRecord,
  options?: {
    readonly expectedBaseDomain?: string | undefined
    readonly nowMs?: number | undefined
    readonly renewalLeadMs?: number | undefined
  }
): boolean {
  if (
    options?.expectedBaseDomain &&
    record.baseDomain.toLowerCase() !== options.expectedBaseDomain.toLowerCase()
  ) {
    return true
  }
  const nowMs = options?.nowMs ?? Date.now()
  const leadMs = options?.renewalLeadMs ?? DEFAULT_TUNNEL_RENEWAL_LEAD_MS
  let expMs = Date.parse(record.expiresAt)
  if (!Number.isFinite(expMs)) {
    try {
      expMs = Date.parse(new crypto.X509Certificate(record.certificatePem).validTo)
    } catch {
      return true
    }
  }
  return !Number.isFinite(expMs) || expMs - nowMs <= leadMs
}

export async function provisionOrReuseRemoteTunnel(options: {
  readonly stateDir: string
  readonly endpoint: RemoteTunnelEndpointConfig
  readonly fetchImpl?: typeof fetch | undefined
  readonly nowMs?: number | undefined
  readonly renewalLeadMs?: number | undefined
  readonly forceRenew?: boolean | undefined
}): Promise<{
  readonly record: PersistedRemoteTunnelRecord
  readonly provisionedFresh: boolean
}> {
  const existing = loadPersistedRemoteTunnelSync(options.stateDir)
  if (
    existing &&
    !options.forceRenew &&
    !shouldRenewRemoteTunnelRecord(existing, {
      expectedBaseDomain: options.endpoint.baseDomain,
      nowMs: options.nowMs,
      renewalLeadMs: options.renewalLeadMs
    })
  ) {
    // Refresh endpoint coordinates if bridge host/port changed on same baseDomain
    if (
      existing.bridgeHost !== options.endpoint.bridgeHost ||
      existing.bridgePort !== options.endpoint.bridgePort ||
      existing.bridgeTls !== options.endpoint.bridgeTls ||
      existing.controlOrigin !== options.endpoint.controlOrigin
    ) {
      const updated: PersistedRemoteTunnelRecord = {
        ...existing,
        controlOrigin: options.endpoint.controlOrigin,
        bridgeHost: options.endpoint.bridgeHost,
        bridgePort: options.endpoint.bridgePort,
        bridgeTls: options.endpoint.bridgeTls
      }
      savePersistedRemoteTunnelSync(options.stateDir, updated)
      return { record: updated, provisionedFresh: false }
    }
    return { record: existing, provisionedFresh: false }
  }

  const baseDomain = options.endpoint.baseDomain.trim().toLowerCase()
  const sameDomainExisting =
    existing && existing.baseDomain.toLowerCase() === baseDomain ? existing : undefined
  const routeId = sameDomainExisting?.routeId ?? mintCtPrivateRouteHex()
  const subId = sameDomainExisting?.subId ?? mintCtPrivateRouteHex()
  const apexHostname = `${routeId}.${baseDomain}`
  const routeHostname = `${subId}.${apexHostname}`
  const publicUrl = `https://${routeHostname}`

  const csrBundle = generateTunnelKeyAndCsr({
    tunnelId: routeId,
    baseDomain
  })

  const fetchFn = options.fetchImpl ?? fetch
  const provisionUrl = `${options.endpoint.controlOrigin.replace(/\/+$/, "")}/v1/tunnel/provision`
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json"
  }
  if (sameDomainExisting?.relayToken) {
    headers["authorization"] = `Bearer ${sameDomainExisting.relayToken}`
  }

  const resp = await fetchFn(provisionUrl, {
    method: "POST",
    headers,
    body: JSON.stringify({
      tunnelId: routeId,
      subId,
      csrPem: csrBundle.csrPem,
      ...(sameDomainExisting?.relayToken ? { relayToken: sameDomainExisting.relayToken } : {})
    })
  })
  const rawText = await resp.text()
  let parsed: Record<string, unknown> = {}
  try {
    parsed = JSON.parse(rawText) as Record<string, unknown>
  } catch {
    // Handled below
  }
  if (!resp.ok) {
    const errMsg =
      typeof parsed["error"] === "string"
        ? parsed["error"]
        : `HTTP ${resp.status}: ${rawText.slice(0, 200)}`
    throw new Error(`Blind TLS tunnel provisioning failed: ${errMsg}`)
  }

  const certificatePem =
    typeof parsed["certificatePem"] === "string" ? parsed["certificatePem"].trim() : ""
  const relayToken =
    typeof parsed["relayToken"] === "string"
      ? parsed["relayToken"].trim()
      : (sameDomainExisting?.relayToken ?? "")
  if (!certificatePem || !relayToken) {
    throw new Error("Tunnel edge returned incomplete certificate or relay capability")
  }

  const privKey = crypto.createPrivateKey(csrBundle.privateKeyPem)
  const leafCert = new crypto.X509Certificate(certificatePem)
  if (!leafCert.checkPrivateKey(privKey)) {
    throw new Error("Issued tunnel certificate does not match local ECDSA P-256 private key")
  }
  const certExpiresMs = Date.parse(leafCert.validTo)
  const expiresAt = Number.isFinite(certExpiresMs)
    ? new Date(certExpiresMs).toISOString()
    : typeof parsed["expiresAt"] === "string"
      ? parsed["expiresAt"]
      : new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString()

  const record: PersistedRemoteTunnelRecord = {
    schemaVersion: 1,
    routeId,
    subId,
    baseDomain,
    apexHostname,
    routeHostname,
    publicUrl,
    controlOrigin: options.endpoint.controlOrigin,
    bridgeHost: options.endpoint.bridgeHost,
    bridgePort: options.endpoint.bridgePort,
    bridgeTls: options.endpoint.bridgeTls,
    relayToken,
    privateKeyPem: csrBundle.privateKeyPem,
    certificatePem: `${certificatePem}\n`,
    issuedAt: new Date(options.nowMs ?? Date.now()).toISOString(),
    expiresAt
  }
  savePersistedRemoteTunnelSync(options.stateDir, record)
  return { record, provisionedFresh: true }
}

export interface ManagedRemoteTunnelHandle {
  readonly record: () => PersistedRemoteTunnelRecord
  readonly publicUrl: string
  readonly routeHostname: string
  readonly reconnectCount: () => number
  readonly renewalCount: () => number
  readonly close: () => Promise<void>
}

export function computeReconnectBackoffMs(
  attempt: number,
  options?: {
    readonly baseDelayMs?: number | undefined
    readonly maxDelayMs?: number | undefined
    readonly jitterRatio?: number | undefined
  }
): number {
  const base = Math.max(50, options?.baseDelayMs ?? 500)
  const max = Math.max(base, options?.maxDelayMs ?? 30_000)
  const exp = Math.min(max, base * Math.pow(2, Math.max(0, Math.min(16, attempt))))
  const jitterRatio = Math.max(0, Math.min(0.5, options?.jitterRatio ?? 0.2))
  if (jitterRatio === 0) return Math.round(exp)
  const rand = (crypto.randomBytes(2).readUInt16BE(0) / 65535) * 2 - 1 // [-1, 1]
  return Math.max(base, Math.min(max, Math.round(exp * (1 + rand * jitterRatio))))
}

/**
 * Managed host-side blind TLS tunnel lifecycle (`psi pair --remote`):
 * - Provisions or reuses `0600` `tunnel.json`
 * - Maintains outbound multiplexed bridge connection to edge relay
 * - Automatically reconnects with exponential backoff on drop
 * - Automatically renews certificate pre-expiry (`< 14d` remaining) and hot-swaps bridge
 */
export async function startManagedRemoteTunnel(options: {
  readonly stateDir: string
  readonly localTargetPort: number
  readonly endpoint: RemoteTunnelEndpointConfig
  readonly fetchImpl?: typeof fetch | undefined
  readonly renewalLeadMs?: number | undefined
  readonly renewalCheckIntervalMs?: number | undefined
  readonly reconnectBaseDelayMs?: number | undefined
  readonly reconnectMaxDelayMs?: number | undefined
  readonly pingIntervalMs?: number | undefined
}): Promise<ManagedRemoteTunnelHandle> {
  const initial = await provisionOrReuseRemoteTunnel({
    stateDir: options.stateDir,
    endpoint: options.endpoint,
    fetchImpl: options.fetchImpl,
    renewalLeadMs: options.renewalLeadMs
  })
  let activeRecord = initial.record
  let activeConn: ConnectedBlindTlsTunnel | undefined
  let stopped = false
  let reconnects = 0
  let renewals = 0
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined
  let connectingPromise: Promise<void> | undefined

  const connectOnce = async (record: PersistedRemoteTunnelRecord): Promise<ConnectedBlindTlsTunnel> =>
    await connectBlindTlsTunnelClient({
      bridgeHost: record.bridgeHost,
      bridgePort: record.bridgePort,
      routeHostname: record.routeHostname,
      localTargetPort: options.localTargetPort,
      privateKeyPem: record.privateKeyPem,
      certificatePem: record.certificatePem,
      relaySecret: record.relayToken,
      bridgeTls: record.bridgeTls,
      bridgeCaPem: options.endpoint.bridgeCaPem,
      pingIntervalMs: options.pingIntervalMs,
      onDisconnect: () => {
        if (!stopped) {
          scheduleReconnect(0)
        }
      }
    })

  const scheduleReconnect = (attempt: number): void => {
    if (stopped || reconnectTimer || connectingPromise) return
    const delayMs = computeReconnectBackoffMs(attempt, {
      baseDelayMs: options.reconnectBaseDelayMs,
      maxDelayMs: options.reconnectMaxDelayMs
    })
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined
      if (stopped) return
      connectingPromise = (async () => {
        try {
          if (
            shouldRenewRemoteTunnelRecord(activeRecord, {
              expectedBaseDomain: options.endpoint.baseDomain,
              renewalLeadMs: options.renewalLeadMs
            })
          ) {
            const renewed = await provisionOrReuseRemoteTunnel({
              stateDir: options.stateDir,
              endpoint: options.endpoint,
              fetchImpl: options.fetchImpl,
              renewalLeadMs: options.renewalLeadMs,
              forceRenew: true
            })
            activeRecord = renewed.record
            if (renewed.provisionedFresh) renewals += 1
          }
          const nextConn = await connectOnce(activeRecord)
          const prev = activeConn
          activeConn = nextConn
          reconnects += 1
          if (prev) await prev.close().catch(() => undefined)
        } catch {
          connectingPromise = undefined
          scheduleReconnect(attempt + 1)
          return
        }
        connectingPromise = undefined
      })()
    }, delayMs)
    reconnectTimer.unref()
  }

  activeConn = await connectOnce(activeRecord)

  const checkEveryMs = Math.max(250, options.renewalCheckIntervalMs ?? 6 * 60 * 60 * 1000)
  const renewalTimer = setInterval(() => {
    if (stopped || connectingPromise) return
    if (
      !shouldRenewRemoteTunnelRecord(activeRecord, {
        expectedBaseDomain: options.endpoint.baseDomain,
        renewalLeadMs: options.renewalLeadMs
      })
    ) {
      return
    }
    void (async () => {
      try {
        const renewed = await provisionOrReuseRemoteTunnel({
          stateDir: options.stateDir,
          endpoint: options.endpoint,
          fetchImpl: options.fetchImpl,
          renewalLeadMs: options.renewalLeadMs,
          forceRenew: true
        })
        if (stopped) return
        activeRecord = renewed.record
        if (renewed.provisionedFresh) renewals += 1
        const nextConn = await connectOnce(activeRecord)
        const prev = activeConn
        activeConn = nextConn
        if (prev) await prev.close().catch(() => undefined)
      } catch {
        // Will retry on next check interval
      }
    })()
  }, checkEveryMs)
  renewalTimer.unref()

  return {
    record: () => activeRecord,
    publicUrl: activeRecord.publicUrl,
    routeHostname: activeRecord.routeHostname,
    reconnectCount: () => reconnects,
    renewalCount: () => renewals,
    close: async () => {
      stopped = true
      clearInterval(renewalTimer)
      if (reconnectTimer) {
        clearTimeout(reconnectTimer)
        reconnectTimer = undefined
      }
      if (activeConn) {
        const cur = activeConn
        activeConn = undefined
        await cur.close().catch(() => undefined)
      }
    }
  }
}
