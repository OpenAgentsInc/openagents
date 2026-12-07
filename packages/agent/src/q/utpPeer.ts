// Firm reason: 6 (Approved packages/agent TypeScript module — BEP 29 uTP + QAD reflexive UDP peer byte-compatible with @coax/bittorrent/utp.coax and @coax/p2p/net_report.coax, #14442 Wave P2)
import crypto from "node:crypto"
import dgram from "node:dgram"

export const UTP_VER = 1
export const UTP_ST_DATA = 0
export const UTP_ST_FIN = 1
export const UTP_ST_STATE = 2
export const UTP_ST_RESET = 3
export const UTP_ST_SYN = 4

export const UTP_EXT_NONE = 0
export const UTP_EXT_SACK = 1

export const UTP_HDR_BYTES = 20
export const UTP_MSS = 1200
export const UTP_MAX_FRAME = 32_768

export interface UtpHeader {
  readonly pktType: number
  readonly version: number
  readonly extension: number
  readonly connectionId: number
  readonly timestampUs: number
  readonly timestampDiffUs: number
  readonly wndSize: number
  readonly seqNr: number
  readonly ackNr: number
}

export interface UtpDecodedPacket {
  readonly hdr: UtpHeader
  readonly payload: Buffer
}

const seqDiff = (a: number, b: number): number => {
  const d = (a - b) & 0xffff
  return d >= 0x8000 ? d - 0x10000 : d
}

const nowUs32 = (): number => Number((process.hrtime.bigint() / 1000n) & 0xffffffffn) >>> 0

export const encodeUtpPacket = (
  pktType: number,
  connectionId: number,
  timestampUs: number,
  timestampDiffUs: number,
  wndSize: number,
  seqNr: number,
  ackNr: number,
  payload?: Uint8Array
): Buffer => {
  const plen = payload?.byteLength ?? 0
  const out = Buffer.allocUnsafe(UTP_HDR_BYTES + plen)
  out[0] = ((pktType & 0x0f) << 4) | UTP_VER
  out[1] = UTP_EXT_NONE
  out.writeUInt16BE(connectionId & 0xffff, 2)
  out.writeUInt32BE(timestampUs >>> 0, 4)
  out.writeUInt32BE(timestampDiffUs >>> 0, 8)
  out.writeUInt32BE(wndSize >>> 0, 12)
  out.writeUInt16BE(seqNr & 0xffff, 16)
  out.writeUInt16BE(ackNr & 0xffff, 18)
  if (payload && plen > 0) {
    Buffer.from(payload.buffer, payload.byteOffset, payload.byteLength).copy(out, UTP_HDR_BYTES)
  }
  return out
}

export const decodeUtpPacket = (pkt: Buffer): UtpDecodedPacket | null => {
  if (pkt.length < UTP_HDR_BYTES) return null
  const ver = pkt[0]! & 0x0f
  const pktType = (pkt[0]! >> 4) & 0x0f
  if (ver !== UTP_VER || pktType > UTP_ST_SYN) return null
  let ext = pkt[1]!
  let pos = UTP_HDR_BYTES
  let hops = 0
  while (ext !== UTP_EXT_NONE) {
    if (hops >= 4 || pos + 2 > pkt.length) return null
    const nextExt = pkt[pos]!
    const extLen = pkt[pos + 1]!
    if (extLen < 4 || extLen % 4 !== 0 || pos + 2 + extLen > pkt.length) return null
    pos += 2 + extLen
    ext = nextExt
    hops += 1
  }
  return {
    hdr: {
      pktType,
      version: ver,
      extension: pkt[1]!,
      connectionId: pkt.readUInt16BE(2),
      timestampUs: pkt.readUInt32BE(4),
      timestampDiffUs: pkt.readUInt32BE(8),
      wndSize: pkt.readUInt32BE(12),
      seqNr: pkt.readUInt16BE(16),
      ackNr: pkt.readUInt16BE(18)
    },
    payload: pkt.subarray(pos)
  }
}

interface TxSegment {
  readonly seq: number
  readonly data: Buffer
  sentAtMs: number
  sends: number
}

/**
 * Lightweight BEP 29 uTP framed-message peer byte-compatible with Coax
 * `coax/lib/bittorrent/utp.coax` + `coax/lib/p2p/transport_utp_e2ee.coax`.
 *
 * Carries length-prefixed `[u32_be(len)][wire_frame]` packets bidirectionally
 * over a bound UDP socket with in-order reassembly, ACK generation, and RTO retransmit.
 */
export class UtpFramedPeer {
  private state: "closed" | "syn_sent" | "connected" = "closed"
  private connIdRecv: number
  private connIdSend: number
  private synSeq: number
  private seqNr: number
  private ackNr = 0
  private hasPeerSeq = false
  private replyMicroUs = 0
  private readonly txQueue = new Map<number, TxSegment>()
  private readonly rxReorder = new Map<number, Buffer>()
  private rxStreamBuf: Buffer = Buffer.alloc(0)
  private readonly sendPacket: (pkt: Buffer) => void
  private readonly onFrame: (frame: Buffer) => void
  private readonly onConnected?: (() => void) | undefined
  private readonly onActivity?: ((rttMs: number) => void) | undefined
  private lastSynSentMs = 0
  private readonly rtoMs = 150

  constructor(opts: {
    readonly connId?: number | undefined
    readonly initSeq?: number | undefined
    readonly sendPacket: (pkt: Buffer) => void
    readonly onFrame: (frame: Buffer) => void
    readonly onConnected?: (() => void) | undefined
    readonly onActivity?: ((rttMs: number) => void) | undefined
  }) {
    const cid = (opts.connId ?? (1000 + Math.floor(Math.random() * 60_000))) & 0xfffe
    this.connIdRecv = cid
    this.connIdSend = (cid + 1) & 0xffff
    this.synSeq = (opts.initSeq ?? 1) & 0xffff
    this.seqNr = this.synSeq
    this.sendPacket = opts.sendPacket
    this.onFrame = opts.onFrame
    this.onConnected = opts.onConnected
    this.onActivity = opts.onActivity
  }

  isConnected(): boolean {
    return this.state === "connected"
  }

  startConnect(): void {
    const ts = nowUs32()
    this.synSeq = this.seqNr
    const pkt = encodeUtpPacket(UTP_ST_SYN, this.connIdRecv, ts, 0, 262_144, this.synSeq, 0)
    this.state = "syn_sent"
    this.seqNr = (this.seqNr + 1) & 0xffff
    this.lastSynSentMs = Date.now()
    this.sendPacket(pkt)
  }

  sendFrame(wireFrame: Uint8Array): boolean {
    if (this.state !== "connected" || wireFrame.byteLength <= 0 || wireFrame.byteLength > UTP_MAX_FRAME) {
      return false
    }
    const framed = Buffer.allocUnsafe(4 + wireFrame.byteLength)
    framed.writeUInt32BE(wireFrame.byteLength >>> 0, 0)
    Buffer.from(wireFrame.buffer, wireFrame.byteOffset, wireFrame.byteLength).copy(framed, 4)

    let off = 0
    while (off < framed.length) {
      const chunk = framed.subarray(off, Math.min(framed.length, off + UTP_MSS))
      const seq = this.seqNr
      this.seqNr = (this.seqNr + 1) & 0xffff
      const seg: TxSegment = {
        seq,
        data: Buffer.from(chunk),
        sentAtMs: Date.now(),
        sends: 1
      }
      this.txQueue.set(seq, seg)
      const pkt = encodeUtpPacket(
        UTP_ST_DATA,
        this.connIdSend,
        nowUs32(),
        this.replyMicroUs,
        262_144,
        seq,
        this.ackNr,
        seg.data
      )
      this.sendPacket(pkt)
      off += chunk.length
    }
    return true
  }

  hasUnackedData(): boolean {
    return this.txQueue.size > 0
  }

  tick(nowMs = Date.now()): void {
    if (this.state === "syn_sent" && nowMs - this.lastSynSentMs >= this.rtoMs) {
      this.lastSynSentMs = nowMs
      const pkt = encodeUtpPacket(UTP_ST_SYN, this.connIdRecv, nowUs32(), 0, 262_144, this.synSeq, 0)
      this.sendPacket(pkt)
      return
    }
    if (this.state !== "connected") return
    for (const seg of this.txQueue.values()) {
      if (nowMs - seg.sentAtMs >= this.rtoMs) {
        seg.sentAtMs = nowMs
        seg.sends += 1
        const pkt = encodeUtpPacket(
          UTP_ST_DATA,
          this.connIdSend,
          nowUs32(),
          this.replyMicroUs,
          262_144,
          seg.seq,
          this.ackNr,
          seg.data
        )
        this.sendPacket(pkt)
      }
    }
  }

  onUdpPacket(raw: Buffer): boolean {
    const dec = decodeUtpPacket(raw)
    if (!dec) return false
    const { hdr, payload } = dec
    const nowUs = nowUs32()
    this.replyMicroUs = (nowUs - hdr.timestampUs) >>> 0

    if (hdr.pktType === UTP_ST_RESET) {
      this.state = "closed"
      return true
    }

    if (hdr.pktType === UTP_ST_SYN) {
      if (this.state === "closed" || this.state === "syn_sent") {
        this.connIdSend = hdr.connectionId
        this.connIdRecv = (hdr.connectionId + 1) & 0xffff
        this.ackNr = hdr.seqNr
        this.hasPeerSeq = true
        this.state = "connected"
        this.sendAck()
        this.onConnected?.()
        this.onActivity?.(1)
        return true
      }
      if (this.state === "connected" && hdr.connectionId === this.connIdSend) {
        this.sendAck()
        return true
      }
      return false
    }

    if (this.state === "syn_sent") {
      if (
        (hdr.pktType === UTP_ST_STATE || hdr.pktType === UTP_ST_DATA) &&
        hdr.connectionId === this.connIdRecv &&
        hdr.ackNr === this.synSeq
      ) {
        this.state = "connected"
        this.ackNr = (hdr.seqNr - 1) & 0xffff
        this.hasPeerSeq = true
        this.onConnected?.()
        this.onActivity?.(1)
        if (hdr.pktType === UTP_ST_STATE) return true
      } else {
        return false
      }
    }

    if (this.state !== "connected") return false
    if (hdr.connectionId !== this.connIdRecv) return false

    // Retire ACKed TX segments
    for (const [seq] of this.txQueue) {
      if (seqDiff(hdr.ackNr, seq) >= 0) {
        this.txQueue.delete(seq)
      }
    }
    this.onActivity?.(1)

    if (hdr.pktType === UTP_ST_DATA) {
      const diff = this.hasPeerSeq ? seqDiff(hdr.seqNr, this.ackNr) : 1
      if (diff >= 1 && diff <= 256) {
        if (!this.rxReorder.has(hdr.seqNr)) {
          this.rxReorder.set(hdr.seqNr, Buffer.from(payload))
        }
        let progressed = false
        while (true) {
          const nextSeq = (this.ackNr + 1) & 0xffff
          const seg = this.rxReorder.get(nextSeq)
          if (!seg) break
          this.rxReorder.delete(nextSeq)
          this.ackNr = nextSeq
          this.hasPeerSeq = true
          progressed = true
          if (seg.length > 0) {
            this.rxStreamBuf =
              this.rxStreamBuf.length === 0 ? seg : Buffer.concat([this.rxStreamBuf, seg])
          }
        }
        if (progressed) {
          this.drainCompleteFrames()
        }
      }
      this.sendAck()
      return true
    }

    if (hdr.pktType === UTP_ST_FIN) {
      this.sendAck()
      return true
    }

    return true
  }

  private sendAck(): void {
    const pkt = encodeUtpPacket(
      UTP_ST_STATE,
      this.connIdSend,
      nowUs32(),
      this.replyMicroUs,
      262_144,
      this.seqNr,
      this.ackNr
    )
    this.sendPacket(pkt)
  }

  private drainCompleteFrames(): void {
    while (this.rxStreamBuf.length >= 4) {
      const flen = this.rxStreamBuf.readUInt32BE(0)
      if (flen <= 0 || flen > UTP_MAX_FRAME) {
        this.rxStreamBuf = Buffer.alloc(0)
        return
      }
      if (this.rxStreamBuf.length < 4 + flen) return
      const frame = Buffer.from(this.rxStreamBuf.subarray(4, 4 + flen))
      this.rxStreamBuf =
        this.rxStreamBuf.length === 4 + flen
          ? Buffer.alloc(0)
          : Buffer.from(this.rxStreamBuf.subarray(4 + flen))
      this.onFrame(frame)
    }
  }
}

/**
 * Discovers the reflexive external UDP `(ip, port)` of an already-bound UDPv4 socket
 * using Wave P1's QAD-lite protocol (`QAD1` request -> `QAD2` echo, byte-compatible with
 * `coax/lib/p2p/net_report.coax` and `apps/daemon/infer-tunnel-relay.coax --udp-probe-port`).
 */
export const probeReflexiveUdpAddress = async (
  sock: dgram.Socket,
  probeHost: string,
  probePort: number,
  timeoutMs = 800
): Promise<{ readonly ip: string; readonly port: number; readonly rttMs: number } | null> => {
  const txid = crypto.randomBytes(12)
  const req = Buffer.alloc(24)
  req.write("QAD1", 0, "ascii")
  txid.copy(req, 4)
  const t0 = Date.now()
  return await new Promise((resolve) => {
    let settled = false
    const done = (val: { readonly ip: string; readonly port: number; readonly rttMs: number } | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      sock.off("message", onMsg)
      resolve(val)
    }
    const onMsg = (msg: Buffer) => {
      if (msg.length !== 35) return
      if (msg[0] !== 0x51 || msg[1] !== 0x41 || msg[2] !== 0x44 || msg[3] !== 0x32) return
      if (!msg.subarray(4, 16).equals(txid)) return
      if (msg[16] !== 4) return
      const port = msg.readUInt16BE(17)
      const ip = `${msg[19]}.${msg[20]}.${msg[21]}.${msg[22]}`
      if (port <= 0) return
      done({ ip, port, rttMs: Math.max(0, Date.now() - t0) })
    }
    const timer = setTimeout(() => done(null), timeoutMs)
    sock.on("message", onMsg)
    try {
      sock.send(req, probePort, probeHost)
    } catch {
      done(null)
    }
  })
}
