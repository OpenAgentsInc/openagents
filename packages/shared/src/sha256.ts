// Firm reason: 6 (Approved packages/shared TypeScript Effect v4 workspace exception #14321)
/**
 * Pure isomorphic FIPS 180-4 SHA-256, UTF-8, hex, and WebCrypto CSPRNG primitives.
 *
 * Strictly browser + WKWebView + Worker + Node safe (zero `node:*` imports, zero Node `Buffer`).
 */

const UTF8_ENCODER = new TextEncoder()

const BYTE_TO_HEX: ReadonlyArray<string> = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, "0")
)

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
])

export const utf8Encode = (text: string): Uint8Array => UTF8_ENCODER.encode(text)

/**
 * Exact UTF-8 byte length of a JS UTF-16 string without allocating a buffer
 * (matches `Buffer.byteLength(text, "utf8")` including lone surrogate U+FFFD replacement).
 */
export const utf8ByteLength = (text: string): number => {
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : 0
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4
        i += 1
      } else {
        bytes += 3
      }
    } else {
      bytes += 3
    }
  }
  return bytes
}

/**
 * Unsigned lexicographical UTF-8 byte comparison matching `Buffer.compare(Buffer.from(a), Buffer.from(b))`.
 */
export const utf8Compare = (a: string, b: string): number => {
  if (a === b) return 0
  const aBytes = UTF8_ENCODER.encode(a)
  const bBytes = UTF8_ENCODER.encode(b)
  const minLen = Math.min(aBytes.length, bBytes.length)
  for (let i = 0; i < minLen; i++) {
    const diff = aBytes[i]! - bBytes[i]!
    if (diff !== 0) return diff < 0 ? -1 : 1
  }
  return aBytes.length === bBytes.length ? 0 : aBytes.length < bBytes.length ? -1 : 1
}

export const bytesToHex = (bytes: Uint8Array): string => {
  let hex = ""
  for (let i = 0; i < bytes.length; i++) {
    hex += BYTE_TO_HEX[bytes[i]!]!
  }
  return hex
}

const hexNibble = (code: number): number => {
  if (code >= 48 && code <= 57) return code - 48
  if (code >= 97 && code <= 102) return code - 87
  if (code >= 65 && code <= 70) return code - 55
  return -1
}

export const hexToBytes = (hex: string): Uint8Array => {
  if (hex.length % 2 !== 0) {
    throw new Error("Invalid hex string length (must be even).")
  }
  const out = new Uint8Array(hex.length / 2)
  for (let i = 0; i < out.length; i++) {
    const hi = hexNibble(hex.charCodeAt(i * 2))
    const lo = hexNibble(hex.charCodeAt(i * 2 + 1))
    if (hi < 0 || lo < 0) {
      throw new Error("Invalid hex character.")
    }
    out[i] = (hi << 4) | lo
  }
  return out
}

export const concatBytes = (...arrays: ReadonlyArray<Uint8Array>): Uint8Array => {
  let total = 0
  for (const arr of arrays) total += arr.length
  const out = new Uint8Array(total)
  let offset = 0
  for (const arr of arrays) {
    out.set(arr, offset)
    offset += arr.length
  }
  return out
}

export const randomBytes32 = (): Uint8Array => {
  const cryptoObj = globalThis.crypto
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== "function") {
    throw new Error("WebCrypto CSPRNG (globalThis.crypto.getRandomValues) is unavailable.")
  }
  return cryptoObj.getRandomValues(new Uint8Array(32))
}

/**
 * Streaming FIPS 180-4 SHA-256 hasher supporting incremental `update()` calls.
 */
export class Sha256 {
  private h0 = 0x6a09e667
  private h1 = 0xbb67ae85
  private h2 = 0x3c6ef372
  private h3 = 0xa54ff53a
  private h4 = 0x510e527f
  private h5 = 0x9b05688c
  private h6 = 0x1f83d9ab
  private h7 = 0x5be0cd19
  private readonly block = new Uint8Array(64)
  private readonly blockView = new DataView(this.block.buffer)
  private readonly w = new Uint32Array(64)
  private blockLen = 0
  private totalBytes = 0
  private finalized = false

  private compressBlock(view: DataView, byteOffset: number): void {
    const w = this.w
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(byteOffset + i * 4, false)
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15]!
      const w2 = w[i - 2]!
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3)
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }

    let a = this.h0
    let b = this.h1
    let c = this.h2
    let d = this.h3
    let e = this.h4
    let f = this.h5
    let g = this.h6
    let h = this.h7

    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (S0 + maj) >>> 0

      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }

    this.h0 = (this.h0 + a) >>> 0
    this.h1 = (this.h1 + b) >>> 0
    this.h2 = (this.h2 + c) >>> 0
    this.h3 = (this.h3 + d) >>> 0
    this.h4 = (this.h4 + e) >>> 0
    this.h5 = (this.h5 + f) >>> 0
    this.h6 = (this.h6 + g) >>> 0
    this.h7 = (this.h7 + h) >>> 0
  }

  update(chunk: string | Uint8Array): this {
    if (this.finalized) {
      throw new Error("Sha256 instance already finalized.")
    }
    const bytes = typeof chunk === "string" ? UTF8_ENCODER.encode(chunk) : chunk
    const len = bytes.length
    if (len === 0) return this
    this.totalBytes += len
    let offset = 0

    if (this.blockLen > 0 && this.blockLen + len >= 64) {
      const needed = 64 - this.blockLen
      this.block.set(bytes.subarray(0, needed), this.blockLen)
      this.compressBlock(this.blockView, 0)
      this.blockLen = 0
      offset = needed
    }

    if (offset + 64 <= len) {
      const directView = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      while (offset + 64 <= len) {
        this.compressBlock(directView, offset)
        offset += 64
      }
    }

    if (offset < len) {
      this.block.set(bytes.subarray(offset), this.blockLen)
      this.blockLen += len - offset
    }

    return this
  }

  digest(): Uint8Array {
    if (this.finalized) {
      throw new Error("Sha256 instance already finalized.")
    }
    this.finalized = true

    this.block[this.blockLen] = 0x80
    this.blockLen += 1

    if (this.blockLen > 56) {
      this.block.fill(0, this.blockLen, 64)
      this.compressBlock(this.blockView, 0)
      this.blockLen = 0
    }

    this.block.fill(0, this.blockLen, 56)
    // totalBits = totalBytes * 8; high 32 bits = floor(totalBytes / 2^29)
    this.blockView.setUint32(56, Math.floor(this.totalBytes / 0x20000000) >>> 0, false)
    this.blockView.setUint32(60, (this.totalBytes * 8) >>> 0, false)
    this.compressBlock(this.blockView, 0)

    const out = new Uint8Array(32)
    const outView = new DataView(out.buffer)
    outView.setUint32(0, this.h0, false)
    outView.setUint32(4, this.h1, false)
    outView.setUint32(8, this.h2, false)
    outView.setUint32(12, this.h3, false)
    outView.setUint32(16, this.h4, false)
    outView.setUint32(20, this.h5, false)
    outView.setUint32(24, this.h6, false)
    outView.setUint32(28, this.h7, false)
    return out
  }

  digestHex(): string {
    return bytesToHex(this.digest())
  }
}

export const sha256Bytes = (...chunks: ReadonlyArray<string | Uint8Array>): Uint8Array => {
  const hasher = new Sha256()
  for (const chunk of chunks) {
    hasher.update(chunk)
  }
  return hasher.digest()
}

export const sha256Hex = (data: string | Uint8Array): string =>
  new Sha256().update(data).digestHex()
