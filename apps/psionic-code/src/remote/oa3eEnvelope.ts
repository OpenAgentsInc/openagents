import crypto from "node:crypto"
import zlib from "node:zlib"
import type { RemotePairingDescriptor, RemotePeerHandshakeInit } from "./pairing.ts"
import { deriveOa3eSessionKey } from "./pairing.ts"

export const OA3E_MAGIC = "OA3E" as const
export const OA3E_VERSION = 3 as const
export const ZSTD_BATCH_COMPRESSION_THRESHOLD_BYTES = 512
export const OA3E_NONCE_BYTES = 12
export const OA3E_AUTH_TAG_BYTES = 16
export const DEFAULT_OA3E_REPLAY_WINDOW_SIZE = 64

const OA3E_MAGIC_BYTES = Buffer.from(OA3E_MAGIC, "ascii")
const FLAG_ZSTD_COMPRESSED = 0x01
const FLAG_PQ_HYBRID = 0x02

interface NodeZstdZlib {
  readonly zstdCompressSync: (buf: Uint8Array) => Buffer
  readonly zstdDecompressSync: (buf: Uint8Array) => Buffer
}

const zstdZlib = zlib as unknown as NodeZstdZlib

export interface Oa3eEnvelope {
  readonly magic: "OA3E"
  readonly version: 3
  readonly sessionId: string
  readonly keyEpoch: number
  readonly seq: number
  readonly compression: "none" | "zstd"
  readonly pqHybrid: boolean
  readonly uncompressedBytes: number
  readonly payloadBytes: number
  readonly nonceBase64: string
  readonly authTagBase64: string
  readonly ciphertextBase64: string
  readonly wireBase64Url: string
}

export function createRemotePeerHandshake(host: RemotePairingDescriptor): {
  readonly handshake: RemotePeerHandshakeInit
  readonly sessionKey: Buffer
} {
  const peerX25519 = crypto.generateKeyPairSync("x25519")
  const hostX25519Pub = crypto.createPublicKey({
    key: Buffer.from(host.x25519PublicKeySpkiBase64Url, "base64url"),
    format: "der",
    type: "spki"
  })
  const x25519Shared = crypto.diffieHellman({
    privateKey: peerX25519.privateKey,
    publicKey: hostX25519Pub
  })
  let mlKemCiphertextB64: string | undefined
  let pqShared: Buffer | undefined
  const kemApi = crypto as unknown as {
    readonly encapsulate?: (pub: crypto.KeyObject) => { ciphertext: Buffer; sharedKey: Buffer }
  }
  if (host.mlKem768PublicKeySpkiBase64Url && typeof kemApi.encapsulate === "function") {
    const hostPqPub = crypto.createPublicKey({
      key: Buffer.from(host.mlKem768PublicKeySpkiBase64Url, "base64url"),
      format: "der",
      type: "spki"
    })
    const encapsulated = kemApi.encapsulate(hostPqPub)
    mlKemCiphertextB64 = encapsulated.ciphertext.toString("base64url")
    pqShared = encapsulated.sharedKey
  }
  const peerSpki = peerX25519.publicKey.export({ type: "spki", format: "der" })
  const sessionKey = deriveOa3eSessionKey({
    sessionId: host.sessionId,
    pairingCode: host.pairingCode,
    x25519SharedSecret: x25519Shared,
    mlKemSharedSecret: pqShared
  })
  return {
    handshake: {
      peerX25519PublicKeySpkiBase64Url: Buffer.from(peerSpki).toString("base64url"),
      ...(mlKemCiphertextB64 ? { mlKem768CiphertextBase64Url: mlKemCiphertextB64 } : {})
    },
    sessionKey
  }
}

function buildHeader16(flags: number, keyEpoch: number, seq: number): Buffer {
  const header = Buffer.alloc(16)
  OA3E_MAGIC_BYTES.copy(header, 0)
  header.writeUInt8(OA3E_VERSION, 4)
  header.writeUInt8(flags & 0xff, 5)
  header.writeUInt16BE(keyEpoch & 0xffff, 6)
  header.writeBigUInt64BE(BigInt(seq), 8)
  return header
}

/**
 * Versioned `OA3E` (`OpenAgents E2EE Envelope v3`) session cipher with:
 * - `node:zlib` `zstdCompressSync` / `zstdDecompressSync` when payload byte length `>= 512`
 * - 16-byte authenticated binary header (`OA3E`, v3, flags, keyEpoch, 64-bit seq)
 * - 96-bit nonce + `AES-256-GCM` ciphertext + 128-bit authentication tag
 * - Sliding anti-replay sequence window rejecting duplicates and stale replays
 */
export class Oa3eSessionCipher {
  readonly sessionId: string
  readonly zstdThresholdBytes: number
  readonly replayWindowSize: number
  private sessionKey: Buffer
  private keyEpoch: number
  private pqHybrid: boolean
  private nextOutboundSeq = 1
  private highestReceivedSeq = 0
  private replayBitmap = 0n

  constructor(options: {
    readonly sessionId: string
    readonly sessionKey: Uint8Array
    readonly keyEpoch?: number | undefined
    readonly pqHybrid?: boolean | undefined
    readonly zstdThresholdBytes?: number | undefined
    readonly replayWindowSize?: number | undefined
  }) {
    if (options.sessionKey.byteLength !== 32) {
      throw new Error(`OA3E AES-256-GCM requires a 32-byte key (got ${options.sessionKey.byteLength}).`)
    }
    this.sessionId = options.sessionId
    this.sessionKey = Buffer.from(options.sessionKey)
    this.keyEpoch = Math.max(1, options.keyEpoch ?? 1)
    this.pqHybrid = options.pqHybrid ?? true
    this.zstdThresholdBytes = Math.max(64, options.zstdThresholdBytes ?? ZSTD_BATCH_COMPRESSION_THRESHOLD_BYTES)
    this.replayWindowSize = Math.min(64, Math.max(8, options.replayWindowSize ?? DEFAULT_OA3E_REPLAY_WINDOW_SIZE))
  }

  rotateKey(nextKey: Uint8Array, nextKeyEpoch?: number, pqHybrid?: boolean): void {
    if (nextKey.byteLength !== 32) {
      throw new Error(`OA3E AES-256-GCM requires a 32-byte key (got ${nextKey.byteLength}).`)
    }
    this.sessionKey = Buffer.from(nextKey)
    this.keyEpoch = nextKeyEpoch ?? this.keyEpoch + 1
    if (pqHybrid !== undefined) this.pqHybrid = pqHybrid
    this.highestReceivedSeq = 0
    this.replayBitmap = 0n
  }

  sealJson(value: unknown): Oa3eEnvelope {
    return this.sealBytes(Buffer.from(JSON.stringify(value), "utf8"))
  }

  sealBytes(rawPlaintext: Uint8Array): Oa3eEnvelope {
    const rawBuf = Buffer.from(rawPlaintext)
    const seq = this.nextOutboundSeq++
    const useZstd = rawBuf.byteLength >= this.zstdThresholdBytes
    const framedPlaintext = useZstd ? zstdZlib.zstdCompressSync(rawBuf) : rawBuf
    const flags =
      (useZstd ? FLAG_ZSTD_COMPRESSED : 0) | (this.pqHybrid ? FLAG_PQ_HYBRID : 0)
    const header = buildHeader16(flags, this.keyEpoch, seq)
    const nonce = crypto.randomBytes(OA3E_NONCE_BYTES)
    const aad = Buffer.concat([header, Buffer.from(this.sessionId, "utf8")])

    const cipher = crypto.createCipheriv("aes-256-gcm", this.sessionKey, nonce, {
      authTagLength: OA3E_AUTH_TAG_BYTES
    })
    cipher.setAAD(aad)
    const ciphertext = Buffer.concat([cipher.update(framedPlaintext), cipher.final()])
    const authTag = cipher.getAuthTag()
    const wire = Buffer.concat([header, nonce, authTag, ciphertext])

    return {
      magic: OA3E_MAGIC,
      version: OA3E_VERSION,
      sessionId: this.sessionId,
      keyEpoch: this.keyEpoch,
      seq,
      compression: useZstd ? "zstd" : "none",
      pqHybrid: this.pqHybrid,
      uncompressedBytes: rawBuf.byteLength,
      payloadBytes: framedPlaintext.byteLength,
      nonceBase64: nonce.toString("base64"),
      authTagBase64: authTag.toString("base64"),
      ciphertextBase64: ciphertext.toString("base64"),
      wireBase64Url: wire.toString("base64url")
    }
  }

  openBytes(envelopeOrWire: Oa3eEnvelope | string | Uint8Array): Buffer {
    const wire =
      typeof envelopeOrWire === "string"
        ? Buffer.from(envelopeOrWire, "base64url")
        : envelopeOrWire instanceof Uint8Array
          ? Buffer.from(envelopeOrWire)
          : Buffer.from(envelopeOrWire.wireBase64Url, "base64url")
    if (wire.byteLength < 16 + OA3E_NONCE_BYTES + OA3E_AUTH_TAG_BYTES) {
      throw new Error("OA3E envelope truncated")
    }
    if (wire.subarray(0, 4).toString("ascii") !== OA3E_MAGIC || wire.readUInt8(4) !== OA3E_VERSION) {
      throw new Error("Unsupported OA3E envelope magic/version")
    }
    const flags = wire.readUInt8(5)
    const seqBig = wire.readBigUInt64BE(8)
    const seq = Number(seqBig)
    if (!Number.isSafeInteger(seq) || seq <= 0) {
      throw new Error("Invalid OA3E sequence counter")
    }
    this.assertNotReplayed(seq)

    const header = wire.subarray(0, 16)
    const nonce = wire.subarray(16, 28)
    const authTag = wire.subarray(28, 44)
    const ciphertext = wire.subarray(44)
    const aad = Buffer.concat([header, Buffer.from(this.sessionId, "utf8")])

    const decipher = crypto.createDecipheriv("aes-256-gcm", this.sessionKey, nonce, {
      authTagLength: OA3E_AUTH_TAG_BYTES
    })
    decipher.setAAD(aad)
    decipher.setAuthTag(authTag)
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()])
    this.commitSequence(seq)

    return (flags & FLAG_ZSTD_COMPRESSED) !== 0 ? zstdZlib.zstdDecompressSync(decrypted) : decrypted
  }

  openJson<T = unknown>(envelopeOrWire: Oa3eEnvelope | string | Uint8Array): T {
    const bytes = this.openBytes(envelopeOrWire)
    return JSON.parse(bytes.toString("utf8")) as T
  }

  private assertNotReplayed(seq: number): void {
    if (this.highestReceivedSeq === 0) return
    if (seq > this.highestReceivedSeq) return
    const delta = this.highestReceivedSeq - seq
    if (delta >= this.replayWindowSize) {
      throw new Error(`OA3E replay rejected: stale sequence ${seq}`)
    }
    const mask = 1n << BigInt(delta)
    if ((this.replayBitmap & mask) !== 0n) {
      throw new Error(`OA3E replay rejected: duplicate sequence ${seq}`)
    }
  }

  private commitSequence(seq: number): void {
    if (seq > this.highestReceivedSeq) {
      const shift = seq - this.highestReceivedSeq
      this.replayBitmap = shift >= 64 ? 1n : ((this.replayBitmap << BigInt(shift)) | 1n)
      this.highestReceivedSeq = seq
    } else {
      const delta = this.highestReceivedSeq - seq
      this.replayBitmap |= 1n << BigInt(delta)
    }
  }
}
