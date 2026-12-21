import crypto from "node:crypto"

const BECH32_CHARSET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l"
const BECH32_CONST = 1
const BECH32M_CONST = 0x2bc830a3

export function bytesToHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex")
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase()
  if (clean.length % 2 !== 0 || !/^[0-9a-f]*$/.test(clean)) {
    throw new Error(`Invalid lowercase hex string (len=${hex.length})`)
  }
  return new Uint8Array(Buffer.from(clean, "hex"))
}

export function sha256Bytes(data: Uint8Array | string): Uint8Array {
  const h = crypto.createHash("sha256")
  h.update(typeof data === "string" ? Buffer.from(data, "utf8") : data)
  return new Uint8Array(h.digest())
}

function bech32Polymod(values: ReadonlyArray<number>): number {
  const gen = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]
  let chk = 1
  for (const v of values) {
    const top = chk >>> 25
    chk = ((chk & 0x1ffffff) << 5) ^ v
    for (let i = 0; i < 5; i++) {
      if (((top >>> i) & 1) !== 0) {
        chk ^= gen[i]!
      }
    }
  }
  return chk >>> 0
}

function hrpExpand(hrp: string): Array<number> {
  const out: Array<number> = []
  for (let i = 0; i < hrp.length; i++) {
    out.push(hrp.charCodeAt(i) >>> 5)
  }
  out.push(0)
  for (let i = 0; i < hrp.length; i++) {
    out.push(hrp.charCodeAt(i) & 31)
  }
  return out
}

function convertBits(
  data: ReadonlyArray<number> | Uint8Array,
  fromBits: number,
  toBits: number,
  pad: boolean
): Uint8Array {
  let acc = 0
  let bits = 0
  const ret: Array<number> = []
  const maxv = (1 << toBits) - 1
  for (let i = 0; i < data.length; i++) {
    const value = data[i]!
    if (value < 0 || value >>> fromBits !== 0) {
      throw new Error("Invalid bit group value")
    }
    acc = (acc << fromBits) | value
    bits += fromBits
    while (bits >= toBits) {
      bits -= toBits
      ret.push((acc >>> bits) & maxv)
    }
  }
  if (pad) {
    if (bits > 0) {
      ret.push((acc << (toBits - bits)) & maxv)
    }
  } else if (bits >= fromBits || ((acc << (toBits - bits)) & maxv) !== 0) {
    throw new Error("Invalid Bech32 zero padding")
  }
  return new Uint8Array(ret)
}

function encodeBech32Generic(hrp: string, payload: Uint8Array, specConst: number): string {
  const lowerHrp = hrp.toLowerCase()
  const words = Array.from(convertBits(payload, 8, 5, true))
  const values = [...hrpExpand(lowerHrp), ...words, 0, 0, 0, 0, 0, 0]
  const mod = (bech32Polymod(values) ^ specConst) >>> 0
  const checksum: Array<number> = []
  for (let p = 0; p < 6; p++) {
    checksum.push((mod >>> (5 * (5 - p))) & 31)
  }
  const combined = [...words, ...checksum]
  let out = `${lowerHrp}1`
  for (const w of combined) {
    out += BECH32_CHARSET[w]!
  }
  return out
}

function decodeBech32Generic(
  encoded: string,
  expectedHrp: string,
  specConst: number
): Uint8Array {
  const trimmed = encoded.trim()
  if (trimmed !== trimmed.toLowerCase() && trimmed !== trimmed.toUpperCase()) {
    throw new Error("Mixed-case Bech32 string")
  }
  const lower = trimmed.toLowerCase()
  const sep = lower.lastIndexOf("1")
  if (sep < 1 || sep + 7 > lower.length) {
    throw new Error("Malformed Bech32 string")
  }
  const hrp = lower.slice(0, sep)
  if (hrp !== expectedHrp) {
    throw new Error(`Unexpected Bech32 prefix '${hrp}', expected '${expectedHrp}'`)
  }
  const words: Array<number> = []
  for (let i = sep + 1; i < lower.length; i++) {
    const idx = BECH32_CHARSET.indexOf(lower[i]!)
    if (idx < 0) throw new Error("Invalid Bech32 character")
    words.push(idx)
  }
  if ((bech32Polymod([...hrpExpand(hrp), ...words]) >>> 0) !== (specConst >>> 0)) {
    throw new Error(`Invalid Bech32 checksum for ${expectedHrp}`)
  }
  return convertBits(words.slice(0, words.length - 6), 5, 8, false)
}

export function encodeNpub(pubkeyHex: string): string {
  const pk = hexToBytes(pubkeyHex)
  if (pk.length !== 32) throw new Error("npub requires 32-byte x-only pubkey")
  return encodeBech32Generic("npub", pk, BECH32_CONST)
}

export function decodeNpub(npub: string): string {
  const pk = decodeBech32Generic(npub, "npub", BECH32_CONST)
  if (pk.length !== 32) throw new Error("Decoded npub is not 32 bytes")
  return bytesToHex(pk)
}

export interface FrostrMemberDescriptor {
  readonly index: number
  readonly pubshare33Hex: string
  /** Transport Nostr x-only pubkey (32B hex) where this signer receives NIP-44 Bifrost messages. */
  readonly transportPubkeyHex: string
}

export interface FrostrGroupCredential {
  readonly version: 1
  readonly threshold: number
  readonly totalSigners: number
  readonly threshPk33Hex: string
  readonly agentPubkeyHex: string
  readonly members: ReadonlyArray<FrostrMemberDescriptor>
}

export interface FrostrShareCredential {
  readonly version: 1
  readonly index: number
  readonly threshold: number
  readonly totalSigners: number
  readonly secshare32Hex: string
  readonly pubshare33Hex: string
  readonly threshPk33Hex: string
  readonly agentPubkeyHex: string
  /** Transport Nostr secret key (32B hex) for this signer's Bifrost NIP-44 channel. */
  readonly transportSecretHex: string
}

/**
 * Encodes a FROSTR group credential (`bfgroup1...`, Bech32m):
 * `[version=1, threshold, total, thresh_pk33, ...(index:u8, pubshare33, transport_pk32)*n]`
 */
export function encodeGroupCredential(group: FrostrGroupCredential): string {
  const n = group.totalSigners
  if (
    group.version !== 1 ||
    group.threshold < 2 ||
    group.threshold > n ||
    n > 16 ||
    group.members.length !== n
  ) {
    throw new Error("Invalid FrostrGroupCredential bounds")
  }
  const tpk = hexToBytes(group.threshPk33Hex)
  if (tpk.length !== 33) throw new Error("threshPk33 must be 33 bytes")
  const buf = new Uint8Array(3 + 33 + n * (1 + 33 + 32))
  buf[0] = 1
  buf[1] = group.threshold
  buf[2] = n
  buf.set(tpk, 3)
  let off = 36
  for (let i = 0; i < n; i++) {
    const m = group.members[i]!
    const ps = hexToBytes(m.pubshare33Hex)
    const tp = hexToBytes(m.transportPubkeyHex)
    if (ps.length !== 33 || tp.length !== 32 || m.index < 0 || m.index >= n) {
      throw new Error(`Invalid FrostrGroupCredential member at ${i}`)
    }
    buf[off] = m.index
    buf.set(ps, off + 1)
    buf.set(tp, off + 34)
    off += 66
  }
  return encodeBech32Generic("bfgroup", buf, BECH32M_CONST)
}

export function decodeGroupCredential(encoded: string): FrostrGroupCredential {
  const buf = decodeBech32Generic(encoded, "bfgroup", BECH32M_CONST)
  if (buf.length < 36 || buf[0] !== 1) {
    throw new Error("Unsupported bfgroup version or truncated payload")
  }
  const threshold = buf[1]!
  const totalSigners = buf[2]!
  if (threshold < 2 || threshold > totalSigners || totalSigners > 16) {
    throw new Error("Invalid bfgroup threshold/total bounds")
  }
  const expectedLen = 36 + totalSigners * 66
  if (buf.length !== expectedLen) {
    throw new Error(`Invalid bfgroup byte length ${buf.length}, expected ${expectedLen}`)
  }
  const tpk = buf.subarray(3, 36)
  const threshPk33Hex = bytesToHex(tpk)
  const agentPubkeyHex = bytesToHex(tpk.subarray(1, 33))
  const members: Array<FrostrMemberDescriptor> = []
  let off = 36
  for (let i = 0; i < totalSigners; i++) {
    const index = buf[off]!
    const pubshare33Hex = bytesToHex(buf.subarray(off + 1, off + 34))
    const transportPubkeyHex = bytesToHex(buf.subarray(off + 34, off + 66))
    members.push({ index, pubshare33Hex, transportPubkeyHex })
    off += 66
  }
  return {
    version: 1,
    threshold,
    totalSigners,
    threshPk33Hex,
    agentPubkeyHex,
    members
  }
}

/**
 * Encodes an individual FROSTR secret share (`bfshare1...`, Bech32m):
 * `[version=1, index, threshold, total, secshare32, pubshare33, thresh_pk33, transport_sk32]`
 */
export function encodeShareCredential(share: FrostrShareCredential): string {
  const ss = hexToBytes(share.secshare32Hex)
  const ps = hexToBytes(share.pubshare33Hex)
  const tpk = hexToBytes(share.threshPk33Hex)
  const tsk = hexToBytes(share.transportSecretHex)
  if (ss.length !== 32 || ps.length !== 33 || tpk.length !== 33 || tsk.length !== 32) {
    throw new Error("Invalid FrostrShareCredential key byte lengths")
  }
  const buf = new Uint8Array(4 + 32 + 33 + 33 + 32)
  buf[0] = 1
  buf[1] = share.index
  buf[2] = share.threshold
  buf[3] = share.totalSigners
  buf.set(ss, 4)
  buf.set(ps, 36)
  buf.set(tpk, 69)
  buf.set(tsk, 102)
  return encodeBech32Generic("bfshare", buf, BECH32M_CONST)
}

export function decodeShareCredential(encoded: string): FrostrShareCredential {
  const buf = decodeBech32Generic(encoded, "bfshare", BECH32M_CONST)
  if (buf.length !== 134 || buf[0] !== 1) {
    throw new Error(`Invalid bfshare payload length (${buf.length})`)
  }
  const index = buf[1]!
  const threshold = buf[2]!
  const totalSigners = buf[3]!
  if (threshold < 2 || threshold > totalSigners || totalSigners > 16 || index >= totalSigners) {
    throw new Error("Invalid bfshare index/threshold bounds")
  }
  const secshare32Hex = bytesToHex(buf.subarray(4, 36))
  const pubshare33Hex = bytesToHex(buf.subarray(36, 69))
  const threshPk33Hex = bytesToHex(buf.subarray(69, 102))
  const agentPubkeyHex = bytesToHex(buf.subarray(70, 102))
  const transportSecretHex = bytesToHex(buf.subarray(102, 134))
  return {
    version: 1,
    index,
    threshold,
    totalSigners,
    secshare32Hex,
    pubshare33Hex,
    threshPk33Hex,
    agentPubkeyHex,
    transportSecretHex
  }
}

export interface UnsignedNostrEvent {
  readonly pubkey: string
  readonly created_at: number
  readonly kind: number
  readonly tags: ReadonlyArray<ReadonlyArray<string>>
  readonly content: string
}

export interface SignedNostrEvent extends UnsignedNostrEvent {
  readonly id: string
  readonly sig: string
}

export function computeNostrEventId(ev: UnsignedNostrEvent): {
  readonly idHex: string
  readonly idBytes: Uint8Array
} {
  const preimage = JSON.stringify([0, ev.pubkey, ev.created_at, ev.kind, ev.tags, ev.content])
  const idBytes = sha256Bytes(preimage)
  return { idHex: bytesToHex(idBytes), idBytes }
}
