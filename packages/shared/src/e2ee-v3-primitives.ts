/**
 * Pure ES2022 cryptographic primitives for `openagents.e2ee.v3` (`OA3E`), PQ-MLS,
 * and E2EE CRDT sync.
 *
 * Strictly isomorphic (zero `node:*` imports, zero Node `Buffer`) so it executes
 * identically in Node, browsers, WKWebView, and Convex V8 isolates:
 *   - BLAKE3 (hash, keyed hash, deriveKey — full single- and multi-chunk tree)
 *   - FIPS 202 SHA3-256 (Keccak-f[1600])
 *   - XChaCha20-Poly1305 (HChaCha20 + RFC 8439 ChaCha20-Poly1305)
 *   - FIPS 197 / SP 800-38D AES-256-GCM (12-byte IV, 16-byte auth tag)
 *   - HKDF-SHA256 & constant-time comparison / zeroization helpers
 */

import { concatBytes, sha256Bytes, utf8Encode } from "./sha256.ts"

// ---------------------------------------------------------------------------
// Utility Helpers
// ---------------------------------------------------------------------------

export const randomBytes = (length: number): Uint8Array => {
  if (!Number.isInteger(length) || length < 0) {
    throw new RangeError(`Invalid random byte length: ${length}`)
  }
  const out = new Uint8Array(length)
  if (length === 0) return out
  const cryptoObj = globalThis.crypto
  if (!cryptoObj || typeof cryptoObj.getRandomValues !== "function") {
    throw new Error("WebCrypto CSPRNG (globalThis.crypto.getRandomValues) is unavailable.")
  }
  // WebCrypto getRandomValues has a 65536-byte per-call cap
  const MAX_CHUNK = 65_536
  for (let offset = 0; offset < length; offset += MAX_CHUNK) {
    const end = Math.min(length, offset + MAX_CHUNK)
    cryptoObj.getRandomValues(out.subarray(offset, end))
  }
  return out
}

export const constantTimeEqual = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!
  }
  return diff === 0
}

export const zeroizeBytes = (buf: Uint8Array | undefined | null): void => {
  if (!buf) return
  buf.fill(0)
}

export const writeU16Be = (value: number): Uint8Array => {
  const out = new Uint8Array(2)
  out[0] = (value >>> 8) & 0xff
  out[1] = value & 0xff
  return out
}

export const writeU32Be = (value: number): Uint8Array => {
  const out = new Uint8Array(4)
  out[0] = (value >>> 24) & 0xff
  out[1] = (value >>> 16) & 0xff
  out[2] = (value >>> 8) & 0xff
  out[3] = value & 0xff
  return out
}

export const writeU64Be = (value: bigint | number): Uint8Array => {
  const v = typeof value === "bigint" ? value : BigInt(value)
  if (v < 0n || v > 0xffff_ffff_ffff_ffffn) {
    throw new RangeError(`u64 out of range: ${v}`)
  }
  const out = new Uint8Array(8)
  const view = new DataView(out.buffer)
  view.setBigUint64(0, v, false)
  return out
}

export const readU16Be = (buf: Uint8Array, offset: number): number =>
  ((buf[offset]! << 8) | buf[offset + 1]!) >>> 0

export const readU32Be = (buf: Uint8Array, offset: number): number =>
  (((buf[offset]! << 24) |
    (buf[offset + 1]! << 16) |
    (buf[offset + 2]! << 8) |
    buf[offset + 3]!) >>>
    0)

export const readU64Be = (buf: Uint8Array, offset: number): bigint => {
  const view = new DataView(buf.buffer, buf.byteOffset + offset, 8)
  return view.getBigUint64(0, false)
}

const B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
const B64_LOOKUP = new Int16Array(128).fill(-1)
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i
}

export const bytesToBase64 = (bytes: Uint8Array): string => {
  let out = ""
  const len = bytes.length
  let i = 0
  for (; i + 2 < len; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!
    out +=
      B64_ALPHABET[(n >>> 18) & 63]! +
      B64_ALPHABET[(n >>> 12) & 63]! +
      B64_ALPHABET[(n >>> 6) & 63]! +
      B64_ALPHABET[n & 63]!
  }
  if (i < len) {
    const b0 = bytes[i]!
    const b1 = i + 1 < len ? bytes[i + 1]! : 0
    const n = (b0 << 16) | (b1 << 8)
    out += B64_ALPHABET[(n >>> 18) & 63]!
    out += B64_ALPHABET[(n >>> 12) & 63]!
    out += i + 1 < len ? B64_ALPHABET[(n >>> 6) & 63]! : "="
    out += "="
  }
  return out
}

export const base64ToBytes = (b64: string): Uint8Array => {
  const clean = b64.replace(/\s+/g, "")
  if (clean.length === 0) return new Uint8Array(0)
  if (clean.length % 4 !== 0) {
    throw new Error("Invalid base64 string length.")
  }
  let pad = 0
  if (clean.endsWith("==")) pad = 2
  else if (clean.endsWith("=")) pad = 1
  const out = new Uint8Array((clean.length / 4) * 3 - pad)
  let outIdx = 0
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = clean.charCodeAt(i)
    const c1 = clean.charCodeAt(i + 1)
    const c2 = clean.charCodeAt(i + 2)
    const c3 = clean.charCodeAt(i + 3)
    const v0 = c0 < 128 ? B64_LOOKUP[c0]! : -1
    const v1 = c1 < 128 ? B64_LOOKUP[c1]! : -1
    const v2 = c2 === 61 ? 0 : c2 < 128 ? B64_LOOKUP[c2]! : -1
    const v3 = c3 === 61 ? 0 : c3 < 128 ? B64_LOOKUP[c3]! : -1
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new Error("Invalid base64 character.")
    }
    const n = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3
    if (outIdx < out.length) out[outIdx++] = (n >>> 16) & 0xff
    if (outIdx < out.length) out[outIdx++] = (n >>> 8) & 0xff
    if (outIdx < out.length) out[outIdx++] = n & 0xff
  }
  return out
}

// ---------------------------------------------------------------------------
// HMAC-SHA256 & HKDF-SHA256 (RFC 2104 / RFC 5869)
// ---------------------------------------------------------------------------

export const hmacSha256 = (key: Uint8Array, message: Uint8Array): Uint8Array => {
  const blockKey = new Uint8Array(64)
  if (key.length > 64) {
    blockKey.set(sha256Bytes(key))
  } else {
    blockKey.set(key)
  }
  const ipad = new Uint8Array(64)
  const opad = new Uint8Array(64)
  for (let i = 0; i < 64; i++) {
    ipad[i] = blockKey[i]! ^ 0x36
    opad[i] = blockKey[i]! ^ 0x5c
  }
  const inner = sha256Bytes(ipad, message)
  return sha256Bytes(opad, inner)
}

export const hkdfSha256 = (
  ikm: Uint8Array,
  salt: Uint8Array,
  info: Uint8Array,
  length: number
): Uint8Array => {
  const effectiveSalt = salt.length > 0 ? salt : new Uint8Array(32)
  const prk = hmacSha256(effectiveSalt, ikm)
  const n = Math.ceil(length / 32)
  if (n > 255) throw new RangeError("HKDF output length too large")
  const out = new Uint8Array(length)
  let prev: Uint8Array = new Uint8Array(0)
  let offset = 0
  for (let i = 1; i <= n; i++) {
    const input = concatBytes(prev, info, new Uint8Array([i]))
    prev = hmacSha256(prk, input)
    const take = Math.min(32, length - offset)
    out.set(prev.subarray(0, take), offset)
    offset += take
  }
  zeroizeBytes(prk)
  return out
}

// ---------------------------------------------------------------------------
// BLAKE3 (Official Specification — Hash, Keyed Hash, DeriveKey)
// ---------------------------------------------------------------------------

const BLAKE3_IV = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
])

const BLAKE3_MSG_PERM = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8] as const

const B3_CHUNK_START = 1 << 0
const B3_CHUNK_END = 1 << 1
const B3_PARENT = 1 << 2
const B3_ROOT = 1 << 3
const B3_KEYED_HASH = 1 << 4
const B3_DERIVE_KEY_CONTEXT = 1 << 5
const B3_DERIVE_KEY_MATERIAL = 1 << 6

const rotr32 = (x: number, n: number): number => (x >>> n) | (x << (32 - n))

const wordsFromLeBytes = (bytes: Uint8Array, offset: number, count: number): Uint32Array => {
  const out = new Uint32Array(count)
  for (let i = 0; i < count; i++) {
    const j = offset + i * 4
    out[i] =
      ((bytes[j] ?? 0) |
        ((bytes[j + 1] ?? 0) << 8) |
        ((bytes[j + 2] ?? 0) << 16) |
        ((bytes[j + 3] ?? 0) << 24)) >>>
      0
  }
  return out
}

const leBytesFromWords = (words: Uint32Array, outLen: number): Uint8Array => {
  const out = new Uint8Array(outLen)
  for (let i = 0; i < outLen; i++) {
    const w = words[i >>> 2]!
    out[i] = (w >>> ((i & 3) * 8)) & 0xff
  }
  return out
}

const blake3Compress = (
  cv: Uint32Array,
  blockWords: Uint32Array,
  counter: bigint,
  blockLen: number,
  flags: number
): Uint32Array => {
  const s = new Uint32Array(16)
  s[0] = cv[0]!
  s[1] = cv[1]!
  s[2] = cv[2]!
  s[3] = cv[3]!
  s[4] = cv[4]!
  s[5] = cv[5]!
  s[6] = cv[6]!
  s[7] = cv[7]!
  s[8] = BLAKE3_IV[0]!
  s[9] = BLAKE3_IV[1]!
  s[10] = BLAKE3_IV[2]!
  s[11] = BLAKE3_IV[3]!
  s[12] = Number(counter & 0xffff_ffffn) >>> 0
  s[13] = Number((counter >> 32n) & 0xffff_ffffn) >>> 0
  s[14] = blockLen >>> 0
  s[15] = flags >>> 0

  let m = new Uint32Array(blockWords)

  const g = (a: number, b: number, c: number, d: number, mx: number, my: number) => {
    s[a] = (s[a]! + s[b]! + mx) >>> 0
    s[d] = rotr32(s[d]! ^ s[a]!, 16)
    s[c] = (s[c]! + s[d]!) >>> 0
    s[b] = rotr32(s[b]! ^ s[c]!, 12)
    s[a] = (s[a]! + s[b]! + my) >>> 0
    s[d] = rotr32(s[d]! ^ s[a]!, 8)
    s[c] = (s[c]! + s[d]!) >>> 0
    s[b] = rotr32(s[b]! ^ s[c]!, 7)
  }

  for (let round = 0; round < 7; round++) {
    // Columns
    g(0, 4, 8, 12, m[0]!, m[1]!)
    g(1, 5, 9, 13, m[2]!, m[3]!)
    g(2, 6, 10, 14, m[4]!, m[5]!)
    g(3, 7, 11, 15, m[6]!, m[7]!)
    // Diagonals
    g(0, 5, 10, 15, m[8]!, m[9]!)
    g(1, 6, 11, 12, m[10]!, m[11]!)
    g(2, 7, 8, 13, m[12]!, m[13]!)
    g(3, 4, 9, 14, m[14]!, m[15]!)

    if (round < 6) {
      const next = new Uint32Array(16)
      for (let i = 0; i < 16; i++) {
        next[i] = m[BLAKE3_MSG_PERM[i]!]!
      }
      m = next
    }
  }

  for (let i = 0; i < 8; i++) {
    s[i] = (s[i]! ^ s[i + 8]!) >>> 0
    s[i + 8] = (s[i + 8]! ^ cv[i]!) >>> 0
  }
  return s
}

interface Blake3Output {
  readonly inputCv: Uint32Array
  readonly blockWords: Uint32Array
  readonly counter: bigint
  readonly blockLen: number
  readonly flags: number
}

const blake3ChainingValue = (out: Blake3Output): Uint32Array =>
  blake3Compress(out.inputCv, out.blockWords, out.counter, out.blockLen, out.flags).slice(0, 8)

const blake3RootOutputBytes = (out: Blake3Output, outLen: number): Uint8Array => {
  const result = new Uint8Array(outLen)
  let offset = 0
  let blockCounter = 0n
  while (offset < outLen) {
    const words = blake3Compress(
      out.inputCv,
      out.blockWords,
      blockCounter,
      out.blockLen,
      out.flags | B3_ROOT
    )
    const blockBytes = leBytesFromWords(words, 64)
    const take = Math.min(64, outLen - offset)
    result.set(blockBytes.subarray(0, take), offset)
    offset += take
    blockCounter += 1n
  }
  return result
}

const blake3ChunkOutput = (
  keyWords: Uint32Array,
  chunk: Uint8Array,
  chunkCounter: bigint,
  baseFlags: number
): Blake3Output => {
  let cv = new Uint32Array(keyWords)
  let offset = 0
  let blocksCompressed = 0
  const len = chunk.length

  while (len - offset > 64) {
    const blockWords = wordsFromLeBytes(chunk, offset, 16)
    const flags = baseFlags | (blocksCompressed === 0 ? B3_CHUNK_START : 0)
    cv = blake3Compress(cv, blockWords, chunkCounter, 64, flags).slice(0, 8)
    offset += 64
    blocksCompressed += 1
  }

  const rem = len - offset
  const lastBlock = new Uint8Array(64)
  if (rem > 0) {
    lastBlock.set(chunk.subarray(offset))
  }
  const blockWords = wordsFromLeBytes(lastBlock, 0, 16)
  const flags =
    baseFlags | (blocksCompressed === 0 ? B3_CHUNK_START : 0) | B3_CHUNK_END
  return {
    inputCv: cv,
    blockWords,
    counter: chunkCounter,
    blockLen: rem,
    flags
  }
}

const blake3ParentOutput = (
  leftCv: Uint32Array,
  rightCv: Uint32Array,
  keyWords: Uint32Array,
  baseFlags: number
): Blake3Output => {
  const blockWords = new Uint32Array(16)
  blockWords.set(leftCv, 0)
  blockWords.set(rightCv, 8)
  return {
    inputCv: keyWords,
    blockWords,
    counter: 0n,
    blockLen: 64,
    flags: baseFlags | B3_PARENT
  }
}

const blake3Core = (
  input: Uint8Array,
  keyWords: Uint32Array,
  baseFlags: number,
  outLen: number
): Uint8Array => {
  if (input.length <= 1024) {
    return blake3RootOutputBytes(blake3ChunkOutput(keyWords, input, 0n, baseFlags), outLen)
  }

  const cvStack: Array<Uint32Array> = []
  let chunkCounter = 0n
  let offset = 0

  while (input.length - offset > 1024) {
    const chunk = input.subarray(offset, offset + 1024)
    let newCv = blake3ChainingValue(blake3ChunkOutput(keyWords, chunk, chunkCounter, baseFlags))
    chunkCounter += 1n
    let totalChunks = chunkCounter
    while ((totalChunks & 1n) === 0n) {
      const left = cvStack.pop()!
      newCv = blake3ChainingValue(blake3ParentOutput(left, newCv, keyWords, baseFlags))
      totalChunks >>= 1n
    }
    cvStack.push(newCv)
    offset += 1024
  }

  let output = blake3ChunkOutput(keyWords, input.subarray(offset), chunkCounter, baseFlags)
  while (cvStack.length > 0) {
    const left = cvStack.pop()!
    output = blake3ParentOutput(left, blake3ChainingValue(output), keyWords, baseFlags)
  }
  return blake3RootOutputBytes(output, outLen)
}

export const blake3Hash = (input: Uint8Array, outLen = 32): Uint8Array =>
  blake3Core(input, BLAKE3_IV, 0, outLen)

export const blake3Keyed = (key32: Uint8Array, input: Uint8Array, outLen = 32): Uint8Array => {
  if (key32.length !== 32) {
    throw new RangeError(`BLAKE3 keyed hash requires 32-byte key (got ${key32.length})`)
  }
  const keyWords = wordsFromLeBytes(key32, 0, 8)
  return blake3Core(input, keyWords, B3_KEYED_HASH, outLen)
}

export const blake3DeriveKey = (
  context: string,
  keyMaterial: Uint8Array,
  outLen = 32
): Uint8Array => {
  const ctxHash = blake3Core(utf8Encode(context), BLAKE3_IV, B3_DERIVE_KEY_CONTEXT, 32)
  const ctxWords = wordsFromLeBytes(ctxHash, 0, 8)
  return blake3Core(keyMaterial, ctxWords, B3_DERIVE_KEY_MATERIAL, outLen)
}

// ---------------------------------------------------------------------------
// FIPS 202 SHA3-256 (Keccak-f[1600], rate = 136 bytes)
// ---------------------------------------------------------------------------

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

const MASK64 = 0xffff_ffff_ffff_ffffn

const rotl64 = (x: bigint, s: number): bigint =>
  ((x << BigInt(s)) | (x >> BigInt(64 - s))) & MASK64

const keccakF1600 = (st: BigUint64Array): void => {
  const bc = new BigUint64Array(5)
  for (let round = 0; round < 24; round++) {
    // Theta
    for (let i = 0; i < 5; i++) {
      bc[i] = st[i]! ^ st[i + 5]! ^ st[i + 10]! ^ st[i + 15]! ^ st[i + 20]!
    }
    for (let i = 0; i < 5; i++) {
      const t = bc[(i + 4) % 5]! ^ rotl64(bc[(i + 1) % 5]!, 1)
      for (let j = 0; j < 25; j += 5) {
        st[j + i] = st[j + i]! ^ t
      }
    }
    // Rho & Pi
    let t = st[1]!
    for (let i = 0; i < 24; i++) {
      const j = KECCAK_PILN[i]!
      const tmp = st[j]!
      st[j] = rotl64(t, KECCAK_ROTC[i]!)
      t = tmp
    }
    // Chi
    for (let j = 0; j < 25; j += 5) {
      for (let i = 0; i < 5; i++) bc[i] = st[j + i]!
      for (let i = 0; i < 5; i++) {
        st[j + i] = bc[i]! ^ ((~bc[(i + 1) % 5]! & MASK64) & bc[(i + 2) % 5]!)
      }
    }
    // Iota
    st[0] = st[0]! ^ KECCAK_RC[round]!
  }
}

export const sha3_256 = (input: Uint8Array): Uint8Array => {
  const rate = 136
  const st = new BigUint64Array(25)
  const block = new Uint8Array(rate)
  const blockView = new DataView(block.buffer)

  let offset = 0
  while (input.length - offset >= rate) {
    block.set(input.subarray(offset, offset + rate))
    for (let i = 0; i < rate / 8; i++) {
      st[i] = st[i]! ^ blockView.getBigUint64(i * 8, true)
    }
    keccakF1600(st)
    offset += rate
  }

  block.fill(0)
  const rem = input.length - offset
  if (rem > 0) block.set(input.subarray(offset))
  block[rem] = block[rem]! ^ 0x06
  block[rate - 1] = block[rate - 1]! ^ 0x80
  for (let i = 0; i < rate / 8; i++) {
    st[i] = st[i]! ^ blockView.getBigUint64(i * 8, true)
  }
  keccakF1600(st)

  const out = new Uint8Array(32)
  const outView = new DataView(out.buffer)
  for (let i = 0; i < 4; i++) {
    outView.setBigUint64(i * 8, st[i]!, true)
  }
  return out
}

// ---------------------------------------------------------------------------
// XChaCha20-Poly1305 (RFC 8439 + draft-irtf-cfrg-xchacha)
// ---------------------------------------------------------------------------

const CHACHA_CONST = new Uint32Array([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574])

const rotl32 = (x: number, n: number): number => (x << n) | (x >>> (32 - n))

const chachaQuarterRound = (s: Uint32Array, a: number, b: number, c: number, d: number): void => {
  s[a] = (s[a]! + s[b]!) >>> 0
  s[d] = rotl32(s[d]! ^ s[a]!, 16)
  s[c] = (s[c]! + s[d]!) >>> 0
  s[b] = rotl32(s[b]! ^ s[c]!, 12)
  s[a] = (s[a]! + s[b]!) >>> 0
  s[d] = rotl32(s[d]! ^ s[a]!, 8)
  s[c] = (s[c]! + s[d]!) >>> 0
  s[b] = rotl32(s[b]! ^ s[c]!, 7)
}

const chacha20Rounds = (s: Uint32Array): void => {
  for (let i = 0; i < 10; i++) {
    chachaQuarterRound(s, 0, 4, 8, 12)
    chachaQuarterRound(s, 1, 5, 9, 13)
    chachaQuarterRound(s, 2, 6, 10, 14)
    chachaQuarterRound(s, 3, 7, 11, 15)
    chachaQuarterRound(s, 0, 5, 10, 15)
    chachaQuarterRound(s, 1, 6, 11, 12)
    chachaQuarterRound(s, 2, 7, 8, 13)
    chachaQuarterRound(s, 3, 4, 9, 14)
  }
}

export const hChaCha20 = (key32: Uint8Array, nonce16: Uint8Array): Uint8Array => {
  const s = new Uint32Array(16)
  s.set(CHACHA_CONST, 0)
  s.set(wordsFromLeBytes(key32, 0, 8), 4)
  s.set(wordsFromLeBytes(nonce16, 0, 4), 12)
  chacha20Rounds(s)
  const outWords = new Uint32Array(8)
  outWords[0] = s[0]!
  outWords[1] = s[1]!
  outWords[2] = s[2]!
  outWords[3] = s[3]!
  outWords[4] = s[12]!
  outWords[5] = s[13]!
  outWords[6] = s[14]!
  outWords[7] = s[15]!
  return leBytesFromWords(outWords, 32)
}

const chacha20Block = (key32: Uint8Array, counter: number, nonce12: Uint8Array): Uint8Array => {
  const init = new Uint32Array(16)
  init.set(CHACHA_CONST, 0)
  init.set(wordsFromLeBytes(key32, 0, 8), 4)
  init[12] = counter >>> 0
  init.set(wordsFromLeBytes(nonce12, 0, 3), 13)
  const working = new Uint32Array(init)
  chacha20Rounds(working)
  for (let i = 0; i < 16; i++) {
    working[i] = (working[i]! + init[i]!) >>> 0
  }
  return leBytesFromWords(working, 64)
}

export const chacha20Xor = (
  key32: Uint8Array,
  counter: number,
  nonce12: Uint8Array,
  input: Uint8Array
): Uint8Array => {
  const out = new Uint8Array(input.length)
  let ctr = counter >>> 0
  for (let offset = 0; offset < input.length; offset += 64) {
    const ks = chacha20Block(key32, ctr, nonce12)
    const end = Math.min(input.length, offset + 64)
    for (let i = offset; i < end; i++) {
      out[i] = input[i]! ^ ks[i - offset]!
    }
    ctr = (ctr + 1) >>> 0
  }
  return out
}

const POLY1305_P = (1n << 130n) - 5n

const leBytesToBigInt = (bytes: Uint8Array): bigint => {
  let acc = 0n
  for (let i = bytes.length - 1; i >= 0; i--) {
    acc = (acc << 8n) | BigInt(bytes[i]!)
  }
  return acc
}

const poly1305Tag = (oneTimeKey32: Uint8Array, msg: Uint8Array): Uint8Array => {
  const rBytes = oneTimeKey32.slice(0, 16)
  rBytes[3] = rBytes[3]! & 15
  rBytes[7] = rBytes[7]! & 15
  rBytes[11] = rBytes[11]! & 15
  rBytes[15] = rBytes[15]! & 15
  rBytes[4] = rBytes[4]! & 252
  rBytes[8] = rBytes[8]! & 252
  rBytes[12] = rBytes[12]! & 252

  const r = leBytesToBigInt(rBytes)
  const s = leBytesToBigInt(oneTimeKey32.subarray(16, 32))

  let acc = 0n
  for (let offset = 0; offset < msg.length; offset += 16) {
    const block = msg.subarray(offset, Math.min(msg.length, offset + 16))
    const n = leBytesToBigInt(block) | (1n << BigInt(block.length * 8))
    acc = ((acc + n) * r) % POLY1305_P
  }
  acc = (acc + s) & ((1n << 128n) - 1n)

  const tag = new Uint8Array(16)
  for (let i = 0; i < 16; i++) {
    tag[i] = Number((acc >> BigInt(i * 8)) & 0xffn)
  }
  return tag
}

const buildPoly1305MacData = (aad: Uint8Array, ciphertext: Uint8Array): Uint8Array => {
  const aadPad = (16 - (aad.length % 16)) % 16
  const ctPad = (16 - (ciphertext.length % 16)) % 16
  const out = new Uint8Array(aad.length + aadPad + ciphertext.length + ctPad + 16)
  out.set(aad, 0)
  out.set(ciphertext, aad.length + aadPad)
  const view = new DataView(out.buffer)
  const lenOff = aad.length + aadPad + ciphertext.length + ctPad
  view.setBigUint64(lenOff, BigInt(aad.length), true)
  view.setBigUint64(lenOff + 8, BigInt(ciphertext.length), true)
  return out
}

export const chacha20Poly1305Seal = (
  key32: Uint8Array,
  nonce12: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array
): Uint8Array => {
  if (key32.length !== 32 || nonce12.length !== 12) {
    throw new RangeError("ChaCha20-Poly1305 requires 32B key and 12B nonce")
  }
  const otk = chacha20Block(key32, 0, nonce12).subarray(0, 32)
  const ct = chacha20Xor(key32, 1, nonce12, plaintext)
  const tag = poly1305Tag(otk, buildPoly1305MacData(aad, ct))
  const out = new Uint8Array(ct.length + 16)
  out.set(ct, 0)
  out.set(tag, ct.length)
  return out
}

export const chacha20Poly1305Open = (
  key32: Uint8Array,
  nonce12: Uint8Array,
  aad: Uint8Array,
  ciphertextWithTag: Uint8Array
): Uint8Array => {
  if (key32.length !== 32 || nonce12.length !== 12) {
    throw new RangeError("ChaCha20-Poly1305 requires 32B key and 12B nonce")
  }
  if (ciphertextWithTag.length < 16) {
    throw new Error("AEAD authentication failed: ciphertext shorter than 16-byte tag")
  }
  const ct = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16)
  const tag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16)
  const otk = chacha20Block(key32, 0, nonce12).subarray(0, 32)
  const expected = poly1305Tag(otk, buildPoly1305MacData(aad, ct))
  if (!constantTimeEqual(tag, expected)) {
    throw new Error("AEAD authentication failed: invalid Poly1305 tag")
  }
  return chacha20Xor(key32, 1, nonce12, ct)
}

export const xchacha20Poly1305Seal = (
  key32: Uint8Array,
  nonce24: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array
): Uint8Array => {
  if (key32.length !== 32 || nonce24.length !== 24) {
    throw new RangeError("XChaCha20-Poly1305 requires 32B key and 24B nonce")
  }
  const subkey = hChaCha20(key32, nonce24.subarray(0, 16))
  const nonce12 = new Uint8Array(12)
  nonce12.set(nonce24.subarray(16, 24), 4)
  try {
    return chacha20Poly1305Seal(subkey, nonce12, aad, plaintext)
  } finally {
    zeroizeBytes(subkey)
  }
}

export const xchacha20Poly1305Open = (
  key32: Uint8Array,
  nonce24: Uint8Array,
  aad: Uint8Array,
  ciphertextWithTag: Uint8Array
): Uint8Array => {
  if (key32.length !== 32 || nonce24.length !== 24) {
    throw new RangeError("XChaCha20-Poly1305 requires 32B key and 24B nonce")
  }
  const subkey = hChaCha20(key32, nonce24.subarray(0, 16))
  const nonce12 = new Uint8Array(12)
  nonce12.set(nonce24.subarray(16, 24), 4)
  try {
    return chacha20Poly1305Open(subkey, nonce12, aad, ciphertextWithTag)
  } finally {
    zeroizeBytes(subkey)
  }
}

// ---------------------------------------------------------------------------
// FIPS 197 AES-256 + NIST SP 800-38D AES-256-GCM (12B IV, 16B tag)
// ---------------------------------------------------------------------------

const AES_SBOX = new Uint8Array([
  0x63, 0x7c, 0x77, 0x7b, 0xf2, 0x6b, 0x6f, 0xc5, 0x30, 0x01, 0x67, 0x2b, 0xfe, 0xd7, 0xab, 0x76,
  0xca, 0x82, 0xc9, 0x7d, 0xfa, 0x59, 0x47, 0xf0, 0xad, 0xd4, 0xa2, 0xaf, 0x9c, 0xa4, 0x72, 0xc0,
  0xb7, 0xfd, 0x93, 0x26, 0x36, 0x3f, 0xf7, 0xcc, 0x34, 0xa5, 0xe5, 0xf1, 0x71, 0xd8, 0x31, 0x15,
  0x04, 0xc7, 0x23, 0xc3, 0x18, 0x96, 0x05, 0x9a, 0x07, 0x12, 0x80, 0xe2, 0xeb, 0x27, 0xb2, 0x75,
  0x09, 0x83, 0x2c, 0x1a, 0x1b, 0x6e, 0x5a, 0xa0, 0x52, 0x3b, 0xd6, 0xb3, 0x29, 0xe3, 0x2f, 0x84,
  0x53, 0xd1, 0x00, 0xed, 0x20, 0xfc, 0xb1, 0x5b, 0x6a, 0xcb, 0xbe, 0x39, 0x4a, 0x4c, 0x58, 0xcf,
  0xd0, 0xef, 0xaa, 0xfb, 0x43, 0x4d, 0x33, 0x85, 0x45, 0xf9, 0x02, 0x7f, 0x50, 0x3c, 0x9f, 0xa8,
  0x51, 0xa3, 0x40, 0x8f, 0x92, 0x9d, 0x38, 0xf5, 0xbc, 0xb6, 0xda, 0x21, 0x10, 0xff, 0xf3, 0xd2,
  0xcd, 0x0c, 0x13, 0xec, 0x5f, 0x97, 0x44, 0x17, 0xc4, 0xa7, 0x7e, 0x3d, 0x64, 0x5d, 0x19, 0x73,
  0x60, 0x81, 0x4f, 0xdc, 0x22, 0x2a, 0x90, 0x88, 0x46, 0xee, 0xb8, 0x14, 0xde, 0x5e, 0x0b, 0xdb,
  0xe0, 0x32, 0x3a, 0x0a, 0x49, 0x06, 0x24, 0x5c, 0xc2, 0xd3, 0xac, 0x62, 0x91, 0x95, 0xe4, 0x79,
  0xe7, 0xc8, 0x37, 0x6d, 0x8d, 0xd5, 0x4e, 0xa9, 0x6c, 0x56, 0xf4, 0xea, 0x65, 0x7a, 0xae, 0x08,
  0xba, 0x78, 0x25, 0x2e, 0x1c, 0xa6, 0xb4, 0xc6, 0xe8, 0xdd, 0x74, 0x1f, 0x4b, 0xbd, 0x8b, 0x8a,
  0x70, 0x3e, 0xb5, 0x66, 0x48, 0x03, 0xf6, 0x0e, 0x61, 0x35, 0x57, 0xb9, 0x86, 0xc1, 0x1d, 0x9e,
  0xe1, 0xf8, 0x98, 0x11, 0x69, 0xd9, 0x8e, 0x94, 0x9b, 0x1e, 0x87, 0xe9, 0xce, 0x55, 0x28, 0xdf,
  0x8c, 0xa1, 0x89, 0x0d, 0xbf, 0xe6, 0x42, 0x68, 0x41, 0x99, 0x2d, 0x0f, 0xb0, 0x54, 0xbb, 0x16
])

const AES_RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40] as const

const xtime = (x: number): number => ((x << 1) ^ (x & 0x80 ? 0x1b : 0)) & 0xff

const aes256ExpandKey = (key32: Uint8Array): Uint8Array => {
  const rk = new Uint8Array(240)
  rk.set(key32, 0)
  let rconIdx = 0
  for (let i = 32; i < 240; i += 4) {
    let t0 = rk[i - 4]!
    let t1 = rk[i - 3]!
    let t2 = rk[i - 2]!
    let t3 = rk[i - 1]!
    if (i % 32 === 0) {
      const tmp = t0
      t0 = AES_SBOX[t1]! ^ AES_RCON[rconIdx++]!
      t1 = AES_SBOX[t2]!
      t2 = AES_SBOX[t3]!
      t3 = AES_SBOX[tmp]!
    } else if (i % 32 === 16) {
      t0 = AES_SBOX[t0]!
      t1 = AES_SBOX[t1]!
      t2 = AES_SBOX[t2]!
      t3 = AES_SBOX[t3]!
    }
    rk[i] = rk[i - 32]! ^ t0
    rk[i + 1] = rk[i - 31]! ^ t1
    rk[i + 2] = rk[i - 30]! ^ t2
    rk[i + 3] = rk[i - 29]! ^ t3
  }
  return rk
}

const aes256EncryptBlock = (rk: Uint8Array, input: Uint8Array): Uint8Array => {
  const s = new Uint8Array(16)
  for (let i = 0; i < 16; i++) s[i] = input[i]! ^ rk[i]!

  for (let round = 1; round <= 14; round++) {
    // SubBytes + ShiftRows
    const t0 = AES_SBOX[s[0]!]!
    const t1 = AES_SBOX[s[5]!]!
    const t2 = AES_SBOX[s[10]!]!
    const t3 = AES_SBOX[s[15]!]!
    const t4 = AES_SBOX[s[4]!]!
    const t5 = AES_SBOX[s[9]!]!
    const t6 = AES_SBOX[s[14]!]!
    const t7 = AES_SBOX[s[3]!]!
    const t8 = AES_SBOX[s[8]!]!
    const t9 = AES_SBOX[s[13]!]!
    const t10 = AES_SBOX[s[2]!]!
    const t11 = AES_SBOX[s[7]!]!
    const t12 = AES_SBOX[s[12]!]!
    const t13 = AES_SBOX[s[1]!]!
    const t14 = AES_SBOX[s[6]!]!
    const t15 = AES_SBOX[s[11]!]!

    const ro = round * 16
    if (round < 14) {
      const mixCol = (c0: number, c1: number, c2: number, c3: number, base: number) => {
        const u = c0 ^ c1 ^ c2 ^ c3
        s[base] = (c0 ^ u ^ xtime(c0 ^ c1)) ^ rk[ro + base]!
        s[base + 1] = (c1 ^ u ^ xtime(c1 ^ c2)) ^ rk[ro + base + 1]!
        s[base + 2] = (c2 ^ u ^ xtime(c2 ^ c3)) ^ rk[ro + base + 2]!
        s[base + 3] = (c3 ^ u ^ xtime(c3 ^ c0)) ^ rk[ro + base + 3]!
      }
      mixCol(t0, t1, t2, t3, 0)
      mixCol(t4, t5, t6, t7, 4)
      mixCol(t8, t9, t10, t11, 8)
      mixCol(t12, t13, t14, t15, 12)
    } else {
      s[0] = t0 ^ rk[ro]!
      s[1] = t1 ^ rk[ro + 1]!
      s[2] = t2 ^ rk[ro + 2]!
      s[3] = t3 ^ rk[ro + 3]!
      s[4] = t4 ^ rk[ro + 4]!
      s[5] = t5 ^ rk[ro + 5]!
      s[6] = t6 ^ rk[ro + 6]!
      s[7] = t7 ^ rk[ro + 7]!
      s[8] = t8 ^ rk[ro + 8]!
      s[9] = t9 ^ rk[ro + 9]!
      s[10] = t10 ^ rk[ro + 10]!
      s[11] = t11 ^ rk[ro + 11]!
      s[12] = t12 ^ rk[ro + 12]!
      s[13] = t13 ^ rk[ro + 13]!
      s[14] = t14 ^ rk[ro + 14]!
      s[15] = t15 ^ rk[ro + 15]!
    }
  }
  return s
}

const ghashMul = (x: Uint8Array, h: Uint8Array): Uint8Array => {
  const z = new Uint8Array(16)
  const v = new Uint8Array(h)
  for (let i = 0; i < 128; i++) {
    const bit = (x[i >>> 3]! >>> (7 - (i & 7))) & 1
    if (bit === 1) {
      for (let j = 0; j < 16; j++) z[j] = z[j]! ^ v[j]!
    }
    const lsb = v[15]! & 1
    for (let j = 15; j > 0; j--) {
      v[j] = ((v[j]! >>> 1) | ((v[j - 1]! & 1) << 7)) & 0xff
    }
    v[0] = (v[0]! >>> 1) ^ (lsb ? 0xe1 : 0)
  }
  return z
}

const ghash = (h: Uint8Array, aad: Uint8Array, ciphertext: Uint8Array): Uint8Array => {
  let y: Uint8Array = new Uint8Array(16)
  const absorb = (data: Uint8Array) => {
    for (let offset = 0; offset < data.length; offset += 16) {
      const end = Math.min(data.length, offset + 16)
      for (let i = offset; i < end; i++) {
        y[i - offset] = y[i - offset]! ^ data[i]!
      }
      y = ghashMul(y, h)
    }
  }
  absorb(aad)
  absorb(ciphertext)
  const lenBlock = new Uint8Array(16)
  const view = new DataView(lenBlock.buffer)
  view.setBigUint64(0, BigInt(aad.length) * 8n, false)
  view.setBigUint64(8, BigInt(ciphertext.length) * 8n, false)
  for (let i = 0; i < 16; i++) y[i] = y[i]! ^ lenBlock[i]!
  return ghashMul(y, h)
}

const incGcmCounter = (ctr: Uint8Array): void => {
  for (let i = 15; i >= 12; i--) {
    const next = (ctr[i]! + 1) & 0xff
    ctr[i] = next
    if (next !== 0) break
  }
}

const aes256Gctr = (rk: Uint8Array, icb: Uint8Array, input: Uint8Array): Uint8Array => {
  const out = new Uint8Array(input.length)
  const ctr = new Uint8Array(icb)
  for (let offset = 0; offset < input.length; offset += 16) {
    const ks = aes256EncryptBlock(rk, ctr)
    const end = Math.min(input.length, offset + 16)
    for (let i = offset; i < end; i++) {
      out[i] = input[i]! ^ ks[i - offset]!
    }
    incGcmCounter(ctr)
  }
  return out
}

export const aes256GcmSeal = (
  key32: Uint8Array,
  nonce12: Uint8Array,
  aad: Uint8Array,
  plaintext: Uint8Array
): Uint8Array => {
  if (key32.length !== 32 || nonce12.length !== 12) {
    throw new RangeError("AES-256-GCM requires 32B key and 12B nonce")
  }
  const rk = aes256ExpandKey(key32)
  try {
    const h = aes256EncryptBlock(rk, new Uint8Array(16))
    const j0 = new Uint8Array(16)
    j0.set(nonce12, 0)
    j0[15] = 1
    const icb = new Uint8Array(j0)
    incGcmCounter(icb)
    const ct = aes256Gctr(rk, icb, plaintext)
    const s = ghash(h, aad, ct)
    const eJ0 = aes256EncryptBlock(rk, j0)
    const out = new Uint8Array(ct.length + 16)
    out.set(ct, 0)
    for (let i = 0; i < 16; i++) {
      out[ct.length + i] = s[i]! ^ eJ0[i]!
    }
    return out
  } finally {
    zeroizeBytes(rk)
  }
}

export const aes256GcmOpen = (
  key32: Uint8Array,
  nonce12: Uint8Array,
  aad: Uint8Array,
  ciphertextWithTag: Uint8Array
): Uint8Array => {
  if (key32.length !== 32 || nonce12.length !== 12) {
    throw new RangeError("AES-256-GCM requires 32B key and 12B nonce")
  }
  if (ciphertextWithTag.length < 16) {
    throw new Error("AEAD authentication failed: ciphertext shorter than 16-byte tag")
  }
  const ct = ciphertextWithTag.subarray(0, ciphertextWithTag.length - 16)
  const tag = ciphertextWithTag.subarray(ciphertextWithTag.length - 16)
  const rk = aes256ExpandKey(key32)
  try {
    const h = aes256EncryptBlock(rk, new Uint8Array(16))
    const j0 = new Uint8Array(16)
    j0.set(nonce12, 0)
    j0[15] = 1
    const s = ghash(h, aad, ct)
    const eJ0 = aes256EncryptBlock(rk, j0)
    const expected = new Uint8Array(16)
    for (let i = 0; i < 16; i++) {
      expected[i] = s[i]! ^ eJ0[i]!
    }
    if (!constantTimeEqual(tag, expected)) {
      throw new Error("AEAD authentication failed: invalid AES-256-GCM tag")
    }
    const icb = new Uint8Array(j0)
    incGcmCounter(icb)
    return aes256Gctr(rk, icb, ct)
  } finally {
    zeroizeBytes(rk)
  }
}
