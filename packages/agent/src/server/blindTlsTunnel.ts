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
  return /^[a-z2-7]{6,32}$/.test(id)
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
    namedCurve: "prime256v1"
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
  readonly close: () => Promise<void>
}

/**
 * Blind TLS SNI Relay Server:
 * - Accepts bridge upgrades on `bridgePort` (`GET /bridge?host=<routeHost>`).
 * - Accepts raw TLS connections on `tlsPort`, peeks ONLY `ClientHello` SNI (`0` private keys!),
 *   and multiplexes encrypted TLS bytes over the matching bridge socket.
 * - Optional `tamperOpenSni` hook exists strictly for adversarial `OT-14` unit tests.
 */
export async function startBlindTlsRelay(options?: {
  readonly tlsPort?: number | undefined
  readonly bridgePort?: number | undefined
  readonly relaySecret?: string | undefined
  readonly tamperOpenSni?: ((realSni: string) => string) | undefined
}): Promise<StartedBlindTlsRelay> {
  const bridges = new Map<
    string,
    {
      readonly socket: Duplex
      readonly visitors: Map<number, net.Socket>
      nextConnId: number
    }
  >()

  const bridgeHttp = http.createServer((_req, res) => {
    res.writeHead(426, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: "Upgrade Required" }))
  })

  bridgeHttp.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1")
    const routeHost = (url.searchParams.get("host") ?? "").trim().toLowerCase()
    if (options?.relaySecret) {
      const auth = req.headers["authorization"] ?? ""
      if (auth !== `Bearer ${options.relaySecret}`) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n")
        socket.destroy()
        return
      }
    }
    if (!routeHost || !/^[a-z0-9.-]+$/.test(routeHost)) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n")
      socket.destroy()
      return
    }
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\n" +
        "Upgrade: psionic-blind-tls\r\n" +
        "Connection: Upgrade\r\n\r\n"
    )
    const entry = {
      socket,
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
          socket.write(encodeTunnelFrame({ type: FRAME_PONG, connId: 0, payload: f.payload }))
          continue
        }
        if (f.type === FRAME_PONG) continue
        const visitor = entry.visitors.get(f.connId)
        if (!visitor) continue
        if (f.type === FRAME_DATA) {
          visitor.write(f.payload)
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
      }
      for (const v of entry.visitors.values()) {
        v.destroy()
      }
      entry.visitors.clear()
    })
    socket.on("error", () => socket.destroy())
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
      if (!bridge) {
        visitor.destroy()
        return
      }
      routed = true
      const connId = bridge.nextConnId++
      bridge.visitors.set(connId, visitor)
      const wireOpenSni = options?.tamperOpenSni ? options.tamperOpenSni(res.sni) : res.sni
      bridge.socket.write(
        encodeTunnelFrame({
          type: FRAME_OPEN,
          connId,
          payload: Buffer.from(JSON.stringify({ sni: wireOpenSni }), "utf8")
        })
      )
      for (let off = 0; off < peekBuf.byteLength; off += MAX_TUNNEL_DATA_CHUNK_BYTES) {
        bridge.socket.write(
          encodeTunnelFrame({
            type: FRAME_DATA,
            connId,
            payload: peekBuf.subarray(off, off + MAX_TUNNEL_DATA_CHUNK_BYTES)
          })
        )
      }
      peekBuf = Buffer.alloc(0)

      visitor.on("data", (c: Buffer) => {
        for (let off = 0; off < c.byteLength; off += MAX_TUNNEL_DATA_CHUNK_BYTES) {
          bridge.socket.write(
            encodeTunnelFrame({
              type: FRAME_DATA,
              connId,
              payload: c.subarray(off, off + MAX_TUNNEL_DATA_CHUNK_BYTES)
            })
          )
        }
      })
      const cleanup = (): void => {
        if (bridge.visitors.delete(connId)) {
          bridge.socket.write(
            encodeTunnelFrame({ type: FRAME_CLOSE, connId, payload: Buffer.alloc(0) })
          )
        }
      }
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
    bridgeHttp.once("error", reject)
    bridgeHttp.listen(options?.bridgePort ?? 0, "127.0.0.1", () => resolve())
  })
  await new Promise<void>((resolve, reject) => {
    tlsEdge.once("error", reject)
    tlsEdge.listen(options?.tlsPort ?? 0, "127.0.0.1", () => resolve())
  })

  const bridgeAddr = bridgeHttp.address() as net.AddressInfo
  const tlsAddr = tlsEdge.address() as net.AddressInfo

  return {
    tlsPort: tlsAddr.port,
    bridgePort: bridgeAddr.port,
    close: async () => {
      for (const b of bridges.values()) {
        b.socket.destroy()
      }
      bridges.clear()
      await Promise.all([
        new Promise<void>((r) => bridgeHttp.close(() => r())),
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
}): Promise<ConnectedBlindTlsTunnel> {
  const expectedHost = options.routeHostname.trim().toLowerCase()
  const outQueue = new PriorityTunnelFrameQueue()
  let sniMismatchRejections = 0

  const bridgeSock = await new Promise<net.Socket>((resolve, reject) => {
    const req = http.request({
      host: options.bridgeHost,
      port: options.bridgePort,
      path: `/bridge?host=${encodeURIComponent(expectedHost)}`,
      headers: {
        Connection: "Upgrade",
        Upgrade: "psionic-blind-tls",
        ...(options.relaySecret ? { Authorization: `Bearer ${options.relaySecret}` } : {})
      }
    })
    req.once("upgrade", (_res, sock, head) => {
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
        outQueue.enqueueControl({ type: FRAME_PONG, connId: 0, payload: f.payload })
        flushOut()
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

  return {
    routeHostname: expectedHost,
    rejectedSniMismatchCount: () => sniMismatchRejections,
    close: async () => {
      for (const s of streams.values()) {
        s.destroy()
      }
      streams.clear()
      bridgeSock.destroy()
    }
  }
}
