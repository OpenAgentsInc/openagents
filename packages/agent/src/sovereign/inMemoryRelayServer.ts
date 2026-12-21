import crypto from "node:crypto"
import http from "node:http"
import type { AddressInfo } from "node:net"
import type { Duplex } from "node:stream"
import type { SignedNostrEvent } from "./credentials.ts"
import type { NostrFilter } from "./nostrRelayClient.ts"
import { SovereignCoreEngine } from "./sovereignCoreWasm.ts"

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"

function encodeWsTextFrame(text: string): Buffer {
  const payload = Buffer.from(text, "utf8")
  const len = payload.length
  if (len < 126) {
    const header = Buffer.from([0x81, len])
    return Buffer.concat([header, payload])
  }
  if (len < 65536) {
    const header = Buffer.alloc(4)
    header[0] = 0x81
    header[1] = 126
    header.writeUInt16BE(len, 2)
    return Buffer.concat([header, payload])
  }
  const header = Buffer.alloc(10)
  header[0] = 0x81
  header[1] = 127
  header.writeBigUInt64BE(BigInt(len), 2)
  return Buffer.concat([header, payload])
}

class WsFrameReader {
  private buf: Buffer = Buffer.alloc(0)

  push(chunk: Buffer): ReadonlyArray<{ readonly opcode: number; readonly payload: Buffer }> {
    this.buf = Buffer.concat([this.buf, chunk])
    const out: Array<{ readonly opcode: number; readonly payload: Buffer }> = []
    while (this.buf.length >= 2) {
      const b0 = this.buf[0]!
      const b1 = this.buf[1]!
      const opcode = b0 & 0x0f
      const masked = (b1 & 0x80) !== 0
      let payloadLen = b1 & 0x7f
      let offset = 2
      if (payloadLen === 126) {
        if (this.buf.length < 4) break
        payloadLen = this.buf.readUInt16BE(2)
        offset = 4
      } else if (payloadLen === 127) {
        if (this.buf.length < 10) break
        payloadLen = Number(this.buf.readBigUInt64BE(2))
        offset = 10
      }
      const maskBytes = masked ? 4 : 0
      if (this.buf.length < offset + maskBytes + payloadLen) break
      const mask = masked ? this.buf.subarray(offset, offset + 4) : null
      offset += maskBytes
      const raw = Buffer.from(this.buf.subarray(offset, offset + payloadLen))
      if (mask) {
        for (let i = 0; i < raw.length; i++) {
          raw[i] = raw[i]! ^ mask[i & 3]!
        }
      }
      this.buf = this.buf.subarray(offset + payloadLen)
      out.push({ opcode, payload: raw })
    }
    return out
  }
}

export function matchesNostrFilter(ev: SignedNostrEvent, f: NostrFilter): boolean {
  if (f.ids && !f.ids.includes(ev.id)) return false
  if (f.authors && !f.authors.includes(ev.pubkey)) return false
  if (f.kinds && !f.kinds.includes(ev.kind)) return false
  if (f.since !== undefined && ev.created_at < f.since) return false
  if (f.until !== undefined && ev.created_at > f.until) return false
  for (const [k, vals] of Object.entries(f)) {
    if (!k.startsWith("#") || !Array.isArray(vals)) continue
    const tagName = k.slice(1)
    const matched = ev.tags.some((t) => t[0] === tagName && t[1] !== undefined && vals.includes(t[1]))
    if (!matched) return false
  }
  return true
}

export interface EmbeddedNostrRelay {
  readonly url: string
  readonly port: number
  readonly storedEvents: () => ReadonlyArray<SignedNostrEvent>
  readonly close: () => Promise<void>
}

/**
 * Embedded RFC-6455 NIP-01 relay verifying BIP-340 Schnorr signatures via `sovereign-core.wasm`
 * and supporting NIP-01 regular, replaceable (`10000..19999`), ephemeral (`20000..29999`),
 * and parameterized replaceable (`30000..39999`) kinds.
 */
export async function startEmbeddedNostrRelay(opts?: {
  readonly port?: number
  readonly core?: SovereignCoreEngine
}): Promise<EmbeddedNostrRelay> {
  const core = opts?.core ?? SovereignCoreEngine.loadSync()
  const eventsById = new Map<string, SignedNostrEvent>()
  const sockets = new Set<Duplex>()
  const clientSubs = new Map<Duplex, Map<string, ReadonlyArray<NostrFilter>>>()

  const upsertEvent = (ev: SignedNostrEvent): void => {
    if (ev.kind >= 20_000 && ev.kind < 30_000) {
      return
    }
    if (ev.kind === 0 || ev.kind === 3 || (ev.kind >= 10_000 && ev.kind < 20_000)) {
      for (const [id, existing] of eventsById.entries()) {
        if (existing.pubkey === ev.pubkey && existing.kind === ev.kind) {
          if (
            ev.created_at > existing.created_at ||
            (ev.created_at === existing.created_at && ev.id < existing.id)
          ) {
            eventsById.delete(id)
          } else {
            return
          }
        }
      }
    } else if (ev.kind >= 30_000 && ev.kind < 40_000) {
      const dTag = ev.tags.find((t) => t[0] === "d")?.[1] ?? ""
      for (const [id, existing] of eventsById.entries()) {
        const exD = existing.tags.find((t) => t[0] === "d")?.[1] ?? ""
        if (existing.pubkey === ev.pubkey && existing.kind === ev.kind && exD === dTag) {
          if (
            ev.created_at > existing.created_at ||
            (ev.created_at === existing.created_at && ev.id < existing.id)
          ) {
            eventsById.delete(id)
          } else {
            return
          }
        }
      }
    }
    eventsById.set(ev.id, ev)
  }

  const sendWsJson = (sock: Duplex, msg: ReadonlyArray<unknown>): void => {
    if (!sock.destroyed && sock.writable) {
      sock.write(encodeWsTextFrame(JSON.stringify(msg)))
    }
  }

  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "application/nostr+json" })
    res.end(
      JSON.stringify({
        name: "openagents-embedded-relay",
        supported_nips: [1, 11, 33, 44, 90]
      })
    )
  })

  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"]
    if (typeof key !== "string") {
      socket.destroy()
      return
    }
    const accept = crypto
      .createHash("sha1")
      .update(key + WS_GUID)
      .digest("base64")
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "\r\n"
      ].join("\r\n")
    )

    sockets.add(socket)
    const subs = new Map<string, ReadonlyArray<NostrFilter>>()
    clientSubs.set(socket, subs)
    const reader = new WsFrameReader()

    socket.on("data", (chunk: Buffer) => {
      for (const frame of reader.push(chunk)) {
        if (frame.opcode === 0x08) {
          socket.end()
          return
        }
        if (frame.opcode === 0x09) {
          socket.write(Buffer.concat([Buffer.from([0x8a, frame.payload.length]), frame.payload]))
          continue
        }
        if (frame.opcode !== 0x01) continue
        let msg: unknown
        try {
          msg = JSON.parse(frame.payload.toString("utf8"))
        } catch {
          continue
        }
        if (!Array.isArray(msg) || typeof msg[0] !== "string") continue
        const verb = msg[0]

        if (verb === "EVENT" && msg[1] && typeof msg[1] === "object") {
          const ev = msg[1] as SignedNostrEvent
          if (!core.verifyNostrEvent(ev)) {
            sendWsJson(socket, ["OK", ev.id ?? "", false, "invalid: Schnorr verification failed"])
            continue
          }
          upsertEvent(ev)
          sendWsJson(socket, ["OK", ev.id, true, ""])
          for (const [peerSock, peerSubs] of clientSubs.entries()) {
            for (const [subId, filters] of peerSubs.entries()) {
              if (filters.some((f) => matchesNostrFilter(ev, f))) {
                sendWsJson(peerSock, ["EVENT", subId, ev])
              }
            }
          }
          continue
        }

        if (verb === "REQ" && typeof msg[1] === "string") {
          const subId = msg[1]
          const filters = msg.slice(2).filter((x): x is NostrFilter => Boolean(x && typeof x === "object"))
          subs.set(subId, filters)
          const matched = Array.from(eventsById.values())
            .filter((ev) => filters.some((f) => matchesNostrFilter(ev, f)))
            .sort((a, b) => a.created_at - b.created_at)
          for (const ev of matched) {
            sendWsJson(socket, ["EVENT", subId, ev])
          }
          sendWsJson(socket, ["EOSE", subId])
          continue
        }

        if (verb === "CLOSE" && typeof msg[1] === "string") {
          subs.delete(msg[1])
        }
      }
    })

    const cleanup = () => {
      sockets.delete(socket)
      clientSubs.delete(socket)
    }
    socket.on("close", cleanup)
    socket.on("error", cleanup)
  })

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject)
    server.listen(opts?.port ?? 0, "127.0.0.1", () => resolve())
  })

  const addr = server.address() as AddressInfo
  return {
    url: `ws://127.0.0.1:${addr.port}`,
    port: addr.port,
    storedEvents: () => Array.from(eventsById.values()),
    close: async () => {
      for (const s of sockets) {
        s.destroy()
      }
      sockets.clear()
      clientSubs.clear()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}
