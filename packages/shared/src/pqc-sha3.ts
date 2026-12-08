/**
 * Pure ES2022 FIPS 202 (SHA3-256, SHA3-512, SHAKE128, SHAKE256 streaming sponge)
 * and FIPS 180-4 synchronous SHA-512 for browser/WKWebView/Node PQC & Ed25519.
 *
 * Strictly isomorphic: zero `node:*` imports, zero Node `Buffer`, zero `.wasm`.
 * Ported 1:1 from `vendor/coax/coax/lib/crypto/{sha3,sha512-kernel}.coax`.
 */

import { zeroizeBytes } from "./e2ee-v3-primitives.ts"

const MASK64 = 0xffff_ffff_ffff_ffffn

const KECCAK_RC: ReadonlyArray<bigint> = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n
]

const KECCAK_ROTC = [
  1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44
] as const

const KECCAK_PILN = [
  10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4, 15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1
] as const

const rotl64 = (x: bigint, s: number): bigint =>
  s === 0 ? x : (((x << BigInt(s)) | (x >> BigInt(64 - s))) & MASK64)

export const keccakPermute = (st: BigUint64Array): void => {
  const bc = new BigUint64Array(5)
  for (let round = 0; round < 24; round++) {
    for (let i = 0; i < 5; i++) {
      bc[i] = st[i]! ^ st[i + 5]! ^ st[i + 10]! ^ st[i + 15]! ^ st[i + 20]!
    }
    for (let i = 0; i < 5; i++) {
      const t = bc[(i + 4) % 5]! ^ rotl64(bc[(i + 1) % 5]!, 1)
      for (let j = 0; j < 25; j += 5) {
        st[j + i] = st[j + i]! ^ t
      }
    }
    let t = st[1]!
    for (let i = 0; i < 24; i++) {
      const j = KECCAK_PILN[i]!
      const tmp = st[j]!
      st[j] = rotl64(t, KECCAK_ROTC[i]!)
      t = tmp
    }
    for (let j = 0; j < 25; j += 5) {
      for (let i = 0; i < 5; i++) bc[i] = st[j + i]!
      for (let i = 0; i < 5; i++) {
        st[j + i] = bc[i]! ^ ((~bc[(i + 1) % 5]! & MASK64) & bc[(i + 2) % 5]!)
      }
    }
    st[0] = st[0]! ^ KECCAK_RC[round]!
  }
}

export const SHAKE128_RATE = 168
export const SHAKE256_RATE = 136
export const SHA3_256_RATE = 136
export const SHA3_512_RATE = 72

const SHA3_DOMAIN = 0x06
const SHAKE_DOMAIN = 0x1f

export class Sha3Sponge {
  private readonly lanes = new BigUint64Array(25)
  private readonly rate: number
  private readonly domain: number
  private readonly outFixed: number
  private pos = 0
  private phase: "init" | "squeeze" | "done" = "init"

  private constructor(rate: number, domain: number, outFixed: number) {
    this.rate = rate
    this.domain = domain
    this.outFixed = outFixed
  }

  static sha3_256(): Sha3Sponge {
    return new Sha3Sponge(SHA3_256_RATE, SHA3_DOMAIN, 32)
  }

  static sha3_512(): Sha3Sponge {
    return new Sha3Sponge(SHA3_512_RATE, SHA3_DOMAIN, 64)
  }

  static shake128(): Sha3Sponge {
    return new Sha3Sponge(SHAKE128_RATE, SHAKE_DOMAIN, 0)
  }

  static shake256(): Sha3Sponge {
    return new Sha3Sponge(SHAKE256_RATE, SHAKE_DOMAIN, 0)
  }

  absorb(data: Uint8Array): this {
    if (this.phase !== "init") {
      throw new Error("Sha3Sponge cannot absorb after padding/finalization")
    }
    let p = this.pos
    const rate = this.rate
    for (let i = 0; i < data.length; i++) {
      const b = BigInt(data[i]!)
      const laneIdx = p >>> 3
      const shift = BigInt((p & 7) * 8)
      this.lanes[laneIdx] = this.lanes[laneIdx]! ^ (b << shift)
      p += 1
      if (p === rate) {
        keccakPermute(this.lanes)
        p = 0
      }
    }
    this.pos = p
    return this
  }

  private applyPad(): void {
    const p = this.pos
    const last = this.rate - 1
    this.lanes[p >>> 3] = this.lanes[p >>> 3]! ^ (BigInt(this.domain) << BigInt((p & 7) * 8))
    this.lanes[last >>> 3] = this.lanes[last >>> 3]! ^ (0x80n << BigInt((last & 7) * 8))
    keccakPermute(this.lanes)
    this.pos = 0
  }

  squeezeInto(out: Uint8Array): Uint8Array {
    if (this.outFixed !== 0) {
      throw new Error("Sha3Sponge fixed-digest mode must call final()")
    }
    if (this.phase === "init") {
      this.applyPad()
      this.phase = "squeeze"
    }
    let p = this.pos
    const rate = this.rate
    for (let i = 0; i < out.length; i++) {
      if (p === rate) {
        keccakPermute(this.lanes)
        p = 0
      }
      out[i] = Number((this.lanes[p >>> 3]! >> BigInt((p & 7) * 8)) & 0xffn)
      p += 1
    }
    this.pos = p
    return out
  }

  squeeze(length: number): Uint8Array {
    return this.squeezeInto(new Uint8Array(length))
  }

  final(): Uint8Array {
    if (this.phase !== "init" || this.outFixed === 0) {
      throw new Error("Sha3Sponge invalid final() call")
    }
    this.applyPad()
    const out = new Uint8Array(this.outFixed)
    for (let i = 0; i < this.outFixed; i++) {
      out[i] = Number((this.lanes[i >>> 3]! >> BigInt((i & 7) * 8)) & 0xffn)
    }
    this.phase = "done"
    return out
  }

  wipe(): void {
    this.lanes.fill(0n)
    this.pos = 0
    this.phase = "done"
  }
}

export const sha3_256Bytes = (...chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  const sp = Sha3Sponge.sha3_256()
  try {
    for (const chunk of chunks) sp.absorb(chunk)
    return sp.final()
  } finally {
    sp.wipe()
  }
}

export const sha3_512Bytes = (...chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  const sp = Sha3Sponge.sha3_512()
  try {
    for (const chunk of chunks) sp.absorb(chunk)
    return sp.final()
  } finally {
    sp.wipe()
  }
}

export const shake128Bytes = (input: Uint8Array, outLen: number): Uint8Array => {
  const sp = Sha3Sponge.shake128()
  try {
    sp.absorb(input)
    return sp.squeeze(outLen)
  } finally {
    sp.wipe()
  }
}

export const shake256Bytes = (input: Uint8Array, outLen: number): Uint8Array => {
  const sp = Sha3Sponge.shake256()
  try {
    sp.absorb(input)
    return sp.squeeze(outLen)
  } finally {
    sp.wipe()
  }
}

// ---------------------------------------------------------------------------
// FIPS 180-4 Synchronous SHA-512 (used by RFC 8032 Ed25519)
// ---------------------------------------------------------------------------

const S512_K: ReadonlyArray<bigint> = [
  0x428a2f98d728ae22n, 0x7137449123ef65cdn, 0xb5c0fbcfec4d3b2fn, 0xe9b5dba58189dbbcn,
  0x3956c25bf348b538n, 0x59f111f1b605d019n, 0x923f82a4af194f9bn, 0xab1c5ed5da6d8118n,
  0xd807aa98a3030242n, 0x12835b0145706fben, 0x243185be4ee4b28cn, 0x550c7dc3d5ffb4e2n,
  0x72be5d74f27b896fn, 0x80deb1fe3b1696b1n, 0x9bdc06a725c71235n, 0xc19bf174cf692694n,
  0xe49b69c19ef14ad2n, 0xefbe4786384f25e3n, 0x0fc19dc68b8cd5b5n, 0x240ca1cc77ac9c65n,
  0x2de92c6f592b0275n, 0x4a7484aa6ea6e483n, 0x5cb0a9dcbd41fbd4n, 0x76f988da831153b5n,
  0x983e5152ee66dfabn, 0xa831c66d2db43210n, 0xb00327c898fb213fn, 0xbf597fc7beef0ee4n,
  0xc6e00bf33da88fc2n, 0xd5a79147930aa725n, 0x06ca6351e003826fn, 0x142929670a0e6e70n,
  0x27b70a8546d22ffcn, 0x2e1b21385c26c926n, 0x4d2c6dfc5ac42aedn, 0x53380d139d95b3dfn,
  0x650a73548baf63den, 0x766a0abb3c77b2a8n, 0x81c2c92e47edaee6n, 0x92722c851482353bn,
  0xa2bfe8a14cf10364n, 0xa81a664bbc423001n, 0xc24b8b70d0f89791n, 0xc76c51a30654be30n,
  0xd192e819d6ef5218n, 0xd69906245565a910n, 0xf40e35855771202an, 0x106aa07032bbd1b8n,
  0x19a4c116b8d2d0c8n, 0x1e376c085141ab53n, 0x2748774cdf8eeb99n, 0x34b0bcb5e19b48a8n,
  0x391c0cb3c5c95a63n, 0x4ed8aa4ae3418acbn, 0x5b9cca4f7763e373n, 0x682e6ff3d6b2b8a3n,
  0x748f82ee5defb2fcn, 0x78a5636f43172f60n, 0x84c87814a1f0ab72n, 0x8cc702081a6439ecn,
  0x90befffa23631e28n, 0xa4506cebde82bde9n, 0xbef9a3f7b2c67915n, 0xc67178f2e372532bn,
  0xca273eceea26619cn, 0xd186b8c721c0c207n, 0xeada7dd6cde0eb1en, 0xf57d4f7fee6ed178n,
  0x06f067aa72176fban, 0x0a637dc5a2c898a6n, 0x113f9804bef90daen, 0x1b710b35131c471bn,
  0x28db77f523047d84n, 0x32caab7b40c72493n, 0x3c9ebe0a15c9bebcn, 0x431d67c49c100d4cn,
  0x4cc5d4becb3e42b6n, 0x597f299cfc657e2an, 0x5fcb6fab3ad6faecn, 0x6c44198c4a475817n
]

const S512_IV: ReadonlyArray<bigint> = [
  0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
  0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n
]

const rotr64 = (x: bigint, n: number): bigint =>
  ((x >> BigInt(n)) | (x << BigInt(64 - n))) & MASK64

const sha512Compress = (h: BigUint64Array, block: Uint8Array, w: BigUint64Array): void => {
  const view = new DataView(block.buffer, block.byteOffset, 128)
  for (let i = 0; i < 16; i++) {
    w[i] = view.getBigUint64(i * 8, false)
  }
  for (let i = 16; i < 80; i++) {
    const x = w[i - 15]!
    const y = w[i - 2]!
    const s0 = rotr64(x, 1) ^ rotr64(x, 8) ^ (x >> 7n)
    const s1 = rotr64(y, 19) ^ rotr64(y, 61) ^ (y >> 6n)
    w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) & MASK64
  }

  let a = h[0]!
  let b = h[1]!
  let c = h[2]!
  let d = h[3]!
  let e = h[4]!
  let f = h[5]!
  let g = h[6]!
  let z = h[7]!

  for (let i = 0; i < 80; i++) {
    const s1 = rotr64(e, 14) ^ rotr64(e, 18) ^ rotr64(e, 41)
    const ch = (e & f) ^ ((~e & MASK64) & g)
    const t1 = (z + s1 + ch + S512_K[i]! + w[i]!) & MASK64
    const s0 = rotr64(a, 28) ^ rotr64(a, 34) ^ rotr64(a, 39)
    const maj = (a & b) ^ (a & c) ^ (b & c)
    const t2 = (s0 + maj) & MASK64
    z = g
    g = f
    f = e
    e = (d + t1) & MASK64
    d = c
    c = b
    b = a
    a = (t1 + t2) & MASK64
  }

  h[0] = (h[0]! + a) & MASK64
  h[1] = (h[1]! + b) & MASK64
  h[2] = (h[2]! + c) & MASK64
  h[3] = (h[3]! + d) & MASK64
  h[4] = (h[4]! + e) & MASK64
  h[5] = (h[5]! + f) & MASK64
  h[6] = (h[6]! + g) & MASK64
  h[7] = (h[7]! + z) & MASK64
  w.fill(0n)
}

export const sha512Bytes = (...chunks: ReadonlyArray<Uint8Array>): Uint8Array => {
  const h = new BigUint64Array(S512_IV)
  const w = new BigUint64Array(80)
  const block = new Uint8Array(128)
  let used = 0
  let totalBytes = 0n

  try {
    for (const chunk of chunks) {
      totalBytes += BigInt(chunk.length)
      let offset = 0
      while (offset < chunk.length) {
        const take = Math.min(128 - used, chunk.length - offset)
        block.set(chunk.subarray(offset, offset + take), used)
        used += take
        offset += take
        if (used === 128) {
          sha512Compress(h, block, w)
          used = 0
        }
      }
    }

    block[used] = 0x80
    block.fill(0, used + 1)
    if (used >= 112) {
      sha512Compress(h, block, w)
      block.fill(0)
    }
    const bitLen = totalBytes << 3n
    const blockView = new DataView(block.buffer)
    blockView.setBigUint64(112, bitLen >> 64n, false)
    blockView.setBigUint64(120, bitLen & MASK64, false)
    sha512Compress(h, block, w)

    const out = new Uint8Array(64)
    const outView = new DataView(out.buffer)
    for (let i = 0; i < 8; i++) {
      outView.setBigUint64(i * 8, h[i]!, false)
    }
    return out
  } finally {
    h.fill(0n)
    w.fill(0n)
    zeroizeBytes(block)
  }
}
