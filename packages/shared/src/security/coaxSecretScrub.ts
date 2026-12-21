/**
 * `#authority` Coax Wasm fast-path & deterministic TypeScript twin for linear-time
 * UTF-8/ASCII credential & secret tripwire scanning (`#14966`).
 *
 * Compiled reproducibly from `runtime/local/kernels/secret-scrub.coax` (`#authority`,
 * 0 surviving mutants) via `coax c --release --freestanding --no-float --library` +
 * `clang --target=wasm32 -nostdlib` + `wasm-opt -Oz` (`runtime/local/kernels/build-wasm.sh`).
 *
 * Strictly browser + Node + Bun safe (zero `node:*` imports, zero `Buffer` dependency).
 */

export type CoaxSecretKind =
  | "none"
  | "private_key_pem"
  | "openagents_token"
  | "provider_sk_key"
  | "github_token"
  | "aws_access_key"
  | "google_api_key"
  | "slack_token"
  | "bearer_token"
  | "gitlab_token"
  | "crypto_private_key"
  | "jwt_token"

export const COAX_SECRET_KIND_BY_CODE: ReadonlyArray<CoaxSecretKind> = [
  "none",
  "private_key_pem",
  "openagents_token",
  "provider_sk_key",
  "github_token",
  "aws_access_key",
  "google_api_key",
  "slack_token",
  "bearer_token",
  "gitlab_token",
  "crypto_private_key",
  "jwt_token"
]

export interface CoaxSecretScrubScanResult {
  readonly clean: boolean
  readonly matchCount: number
  readonly firstKind: CoaxSecretKind
  readonly firstKindCode: number
  readonly firstOffset: number
  readonly firstLength: number
}

export const SECRET_SCRUB_WASM_SHA256 =
  "a9542c555d500da048a9c3517d5265bf6ac96c6f0e0cd34b891bff40658d7046"
export const SECRET_SCRUB_WASM_BYTE_LENGTH = 4058

const SECRET_SCRUB_OUT_WORDS = 4
const SECRET_SCRUB_RESET_MEMORY_THRESHOLD_BYTES = 8 * 1024 * 1024
const WASM_PAGE_BYTES = 65_536

// Embedded standalone zero-import Wasm binary built from runtime/local/kernels/secret-scrub.coax.
// BEGIN_SECRET_SCRUB_WASM_BASE64
export const SECRET_SCRUB_WASM_BASE64 =
  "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"
// END_SECRET_SCRUB_WASM_BASE64

interface SecretScrubWasmExports {
  readonly memory: WebAssembly.Memory
  readonly __heap_base: WebAssembly.Global
  readonly coax_secret_scrub_scan: (
    bufPtr: number,
    bufLen: number,
    outPtr: number,
    outLen: number
  ) => number
}

const utf8Encoder = new TextEncoder()
let cachedWasmBytes: Uint8Array | null = null
let cachedModule: WebAssembly.Module | null = null
let cachedExports: SecretScrubWasmExports | null = null
let wasmUnavailable = false

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i) & 0xff
  }
  return out
}

export function getSecretScrubWasmBytes(): Uint8Array {
  if (cachedWasmBytes !== null) {
    return cachedWasmBytes
  }
  cachedWasmBytes = decodeBase64(SECRET_SCRUB_WASM_BASE64)
  return cachedWasmBytes
}

function getSecretScrubWasmExports(): SecretScrubWasmExports | null {
  if (wasmUnavailable) {
    return null
  }
  if (cachedExports !== null) {
    return cachedExports
  }
  try {
    if (cachedModule === null) {
      const bytes = getSecretScrubWasmBytes()
      const mod = new WebAssembly.Module(bytes as BufferSource)
      if (WebAssembly.Module.imports(mod).length !== 0) {
        throw new Error("secret-scrub.wasm must be a standalone zero-import Coax module.")
      }
      cachedModule = mod
    }
    const inst = new WebAssembly.Instance(cachedModule)
    cachedExports = inst.exports as unknown as SecretScrubWasmExports
    return cachedExports
  } catch {
    wasmUnavailable = true
    return null
  }
}

function decodeKindCode(code: number): CoaxSecretKind {
  return COAX_SECRET_KIND_BY_CODE[code] ?? "none"
}

/**
 * Executes the compiled `#authority` Coax Wasm `secret-scrub` kernel directly.
 * Throws if `WebAssembly` instantiation is unavailable in the host environment.
 */
export function scanSecretBytesWithCoaxWasm(buf: Uint8Array): CoaxSecretScrubScanResult {
  const exports = getSecretScrubWasmExports()
  if (exports === null) {
    throw new Error("Coax secret-scrub WebAssembly module is unavailable in this environment.")
  }

  const heapBase = Number(exports.__heap_base.value)
  const outPtr = (heapBase + 7) & ~7
  const inPtr = outPtr + 32
  const neededBytes = inPtr + buf.byteLength
  const currentBytes = exports.memory.buffer.byteLength
  if (neededBytes > currentBytes) {
    const extraPages = Math.ceil((neededBytes - currentBytes) / WASM_PAGE_BYTES)
    exports.memory.grow(extraPages)
  }

  try {
    if (buf.byteLength > 0) {
      new Uint8Array(exports.memory.buffer, inPtr, buf.byteLength).set(buf)
    }
    exports.coax_secret_scrub_scan(inPtr, buf.byteLength, outPtr, SECRET_SCRUB_OUT_WORDS)
    const out = new Int32Array(exports.memory.buffer, outPtr, SECRET_SCRUB_OUT_WORDS)
    const matchCount = out[0]!
    const firstKindCode = out[1]!
    const firstOffset = out[2]!
    const firstLength = out[3]!
    return {
      clean: matchCount === 0,
      matchCount,
      firstKind: decodeKindCode(firstKindCode),
      firstKindCode,
      firstOffset,
      firstLength
    }
  } finally {
    if (exports.memory.buffer.byteLength > SECRET_SCRUB_RESET_MEMORY_THRESHOLD_BYTES) {
      cachedExports = null
    }
  }
}

// ---- Exact 1:1 Reference TypeScript Twin of runtime/local/kernels/secret-scrub.coax ----

const isLowerNum = (c: number): boolean =>
  (c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39)
const isUpperAlnum = (c: number): boolean =>
  (c >= 0x41 && c <= 0x5a) || (c >= 0x30 && c <= 0x39)
const isAlnum = (c: number): boolean => isLowerNum(c) || (c >= 0x41 && c <= 0x5a)
const isWord = (c: number): boolean => isAlnum(c) || c === 0x5f
const isSlug = (c: number): boolean => isWord(c) || c === 0x2d
const isOaTok = (c: number): boolean => isSlug(c) || c === 0x2e
const isSlackTok = (c: number): boolean => isAlnum(c) || c === 0x2d
const isBearerTok = (c: number): boolean =>
  isOaTok(c) || c === 0x7e || c === 0x2b || c === 0x2f

function startsWithAscii(buf: Uint8Array, pos: number, pat: string): boolean {
  if (pos + pat.length > buf.byteLength) return false
  for (let i = 0; i < pat.length; i += 1) {
    if (buf[pos + i] !== pat.charCodeAt(i)) return false
  }
  return true
}

function scanRun(
  buf: Uint8Array,
  start: number,
  pred: (c: number) => boolean
): number {
  let j = start
  while (j < buf.byteLength && pred(buf[j]!)) {
    j += 1
  }
  return j
}

function matchAtReference(
  buf: Uint8Array,
  pos: number,
  prevWord: boolean,
  prevSlug: boolean
): { readonly kindCode: number; readonly length: number } {
  const end = buf.byteLength

  if (startsWithAscii(buf, pos, "-----BEGIN ")) {
    let j = pos + 11
    while (j < end && (isUpperAlnum(buf[j]!) || buf[j] === 0x20)) {
      j += 1
    }
    if (j - pos >= 22 && startsWithAscii(buf, j - 11, "PRIVATE KEY-----")) {
      return { kindCode: 1, length: j + 5 - pos }
    }
    return { kindCode: 0, length: 0 }
  }

  if (!prevSlug) {
    if (startsWithAscii(buf, pos, "oa_")) {
      const n = scanRun(buf, pos + 3, isOaTok) - pos
      return n >= 16 ? { kindCode: 2, length: n } : { kindCode: 0, length: 0 }
    }
    if (startsWithAscii(buf, pos, "oak_")) {
      const n = scanRun(buf, pos + 4, isOaTok) - pos
      return n >= 14 ? { kindCode: 2, length: n } : { kindCode: 0, length: 0 }
    }
    if (startsWithAscii(buf, pos, "smct_")) {
      const n = scanRun(buf, pos + 5, isSlug) - pos
      return n >= 17 ? { kindCode: 2, length: n } : { kindCode: 0, length: 0 }
    }
    if (startsWithAscii(buf, pos, "sk-")) {
      const n = scanRun(buf, pos + 3, isSlug) - pos
      return n >= 23 ? { kindCode: 3, length: n } : { kindCode: 0, length: 0 }
    }
    if (startsWithAscii(buf, pos, "eyJ")) {
      const p1 = scanRun(buf, pos + 3, isSlug)
      if (p1 - pos >= 13 && startsWithAscii(buf, p1, ".eyJ")) {
        const p2 = scanRun(buf, p1 + 4, isSlug)
        if (p2 - p1 >= 14 && p2 < end && buf[p2] === 0x2e) {
          const p3 = scanRun(buf, p2 + 1, isSlug)
          if (p3 - p2 >= 11) {
            return { kindCode: 11, length: p3 - pos }
          }
        }
      }
      return { kindCode: 0, length: 0 }
    }
  }

  if (prevWord) {
    return { kindCode: 0, length: 0 }
  }

  if (startsWithAscii(buf, pos, "AKIA") || startsWithAscii(buf, pos, "ASIA")) {
    if (pos + 20 <= end) {
      let ok = true
      for (let k = 4; k < 20; k += 1) {
        if (!isUpperAlnum(buf[pos + k]!)) {
          ok = false
          break
        }
      }
      if (ok && (pos + 20 === end || !isWord(buf[pos + 20]!))) {
        return { kindCode: 5, length: 20 }
      }
    }
    return { kindCode: 0, length: 0 }
  }

  if (startsWithAscii(buf, pos, "AIza")) {
    const n = scanRun(buf, pos + 4, isSlug) - pos
    return n >= 34 ? { kindCode: 6, length: n } : { kindCode: 0, length: 0 }
  }

  if (pos + 24 <= end && startsWithAscii(buf, pos, "gh") && buf[pos + 3] === 0x5f) {
    const m = buf[pos + 2]
    if (m === 0x70 || m === 0x6f || m === 0x75 || m === 0x73 || m === 0x72) {
      const n = scanRun(buf, pos + 4, isAlnum) - pos
      if (n >= 24) return { kindCode: 4, length: n }
    }
    return { kindCode: 0, length: 0 }
  }

  if (startsWithAscii(buf, pos, "github_pat_")) {
    const n = scanRun(buf, pos + 11, isWord) - pos
    return n >= 31 ? { kindCode: 4, length: n } : { kindCode: 0, length: 0 }
  }

  if (startsWithAscii(buf, pos, "glpat-")) {
    const n = scanRun(buf, pos + 6, isSlug) - pos
    return n >= 22 ? { kindCode: 9, length: n } : { kindCode: 0, length: 0 }
  }

  if (pos + 15 <= end && startsWithAscii(buf, pos, "xox") && buf[pos + 4] === 0x2d) {
    const t = buf[pos + 3]
    if (t === 0x61 || t === 0x62 || t === 0x70 || t === 0x72 || t === 0x73) {
      const n = scanRun(buf, pos + 5, isSlackTok) - pos
      if (n >= 15) return { kindCode: 7, length: n }
    }
    return { kindCode: 0, length: 0 }
  }

  if (startsWithAscii(buf, pos, "xprv")) {
    const n = scanRun(buf, pos + 4, isAlnum) - pos
    return n >= 64 ? { kindCode: 10, length: n } : { kindCode: 0, length: 0 }
  }

  if (startsWithAscii(buf, pos, "nsec1")) {
    const n = scanRun(buf, pos + 5, isLowerNum) - pos
    return n >= 55 ? { kindCode: 10, length: n } : { kindCode: 0, length: 0 }
  }

  if (startsWithAscii(buf, pos, "Bearer") || startsWithAscii(buf, pos, "bearer")) {
    let ws = pos + 6
    while (ws < end && (buf[ws] === 0x20 || buf[ws] === 0x09)) {
      ws += 1
    }
    if (ws > pos + 6 && !startsWithAscii(buf, ws, "[REDACTED")) {
      let j = scanRun(buf, ws, isBearerTok)
      if (j - ws >= 20) {
        while (j < end && buf[j] === 0x3d) {
          j += 1
        }
        return { kindCode: 8, length: j - pos }
      }
    }
  }

  return { kindCode: 0, length: 0 }
}

/**
 * Pure TypeScript reference twin matching `runtime/local/kernels/secret-scrub.coax` bit-for-bit.
 */
export function scanSecretBytesReferenceTs(buf: Uint8Array): CoaxSecretScrubScanResult {
  let matchCount = 0
  let firstKindCode = 0
  let firstOffset = -1
  let firstLength = 0

  let i = 0
  while (i < buf.byteLength) {
    const prevWord = i > 0 && isWord(buf[i - 1]!)
    const prevSlug = i > 0 && isSlug(buf[i - 1]!)
    const hit = matchAtReference(buf, i, prevWord, prevSlug)
    if (hit.kindCode !== 0) {
      if (matchCount === 0) {
        firstKindCode = hit.kindCode
        firstOffset = i
        firstLength = hit.length
      }
      matchCount += 1
      i += hit.length
    } else {
      i += 1
    }
  }

  return {
    clean: matchCount === 0,
    matchCount,
    firstKind: decodeKindCode(firstKindCode),
    firstKindCode,
    firstOffset,
    firstLength
  }
}

/**
 * Scans UTF-8/ASCII bytes via the `#authority` Coax Wasm fast-path, falling back
 * deterministically to `scanSecretBytesReferenceTs` if Wasm is blocked by CSP.
 */
export function scanSecretBytesWithCoax(buf: Uint8Array): CoaxSecretScrubScanResult {
  const exports = getSecretScrubWasmExports()
  if (exports !== null) {
    return scanSecretBytesWithCoaxWasm(buf)
  }
  return scanSecretBytesReferenceTs(buf)
}

/**
 * Encodes `text` as UTF-8 and scans for credential signatures via `scanSecretBytesWithCoax`.
 */
export function scanSecretTextWithCoax(text: string): CoaxSecretScrubScanResult {
  if (text.length === 0) {
    return {
      clean: true,
      matchCount: 0,
      firstKind: "none",
      firstKindCode: 0,
      firstOffset: -1,
      firstLength: 0
    }
  }
  return scanSecretBytesWithCoax(utf8Encoder.encode(text))
}
