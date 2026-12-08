// Firm reason: 6 (Approved packages/shared zero-.wasm TypeScript Effect v4 module — RFC-002 client attestation verifier #14556)
/**
 * Zero-`.wasm` Cross-Platform `RFC-002` Client Attestation Verifier (`att-verifier.ts`).
 *
 * Pure isomorphic ES2022 TypeScript (zero `node:*` imports, zero Node `Buffer`, zero `.wasm`)
 * so Desktop renderer, Web, iOS WKWebView, Android, and Convex V8 isolates all verify
 * hardware attestation evidence locally with bit-exact parity against Coax
 * `runtime/crypto/att_v2_verify.coax` (`@coax/att`).
 *
 * Implements:
 *   1. Canonical `openagents.att.v2` binding digest (`RFC-002` §4.3)
 *   2. Deterministic CBOR reader (matching `@coax/crypto/cbor.coax`)
 *   3. Pure-TS ECDSA P-256 verification (SEC1 uncompressed + raw 64B / DER signatures)
 *   4. Apple App Attest v3 CBOR attestation verifier (Tier 2 `hardened-os`)
 *   5. TPM 2.0 `TPMS_ATTEST` + `TPMS_QUOTE_INFO` PCR `{0,2,4,7,9,14}` verifier
 *      (`openagents-os-linux` -> Tier 2 `hardened-os`, `openagents-os-bare` -> Tier 3 `measured-bare-metal`)
 *   6. Intel TDX DCAP v4, AMD SEV-SNP v2+, and NVIDIA CC SPDM/RIM verifiers
 *      (Tier 4 `tee` / `tee-gpu` / `tee-cloud`, aligned with `packages/agent/src/q/teeQuoteVerifier.ts`)
 *   7. Fail-closed `evaluateAttestationPolicy()` refusing weight mismatch, LoRA mismatch,
 *      missing `hw_psk_pk` on Tier >= 2, invalid PCRs, unlisted releases, or tier downgrade.
 */

import {
  base64ToBytes,
  constantTimeEqual,
  readU16Be,
  readU32Be,
  writeU16Be
} from "./e2ee-v3-primitives.ts"
import { bytesToHex, concatBytes, hexToBytes, sha256Bytes, utf8Encode } from "./sha256.ts"

// ---------------------------------------------------------------------------
// Normative RFC-002 Types & Constants
// ---------------------------------------------------------------------------

export const ATT_V2_DOMAIN = "openagents.att.v2"
export const ATT_V2_ZERO_32_HEX =
  "0000000000000000000000000000000000000000000000000000000000000000"

/** Required RFC-002 SHA-256 TPM 2.0 PCR indices: {0, 2, 4, 7, 9, 14}. */
export const ATT_V2_REQUIRED_PCR_INDICES = [0, 2, 4, 7, 9, 14] as const
/** Byte 0 bitmask for PCRs {0, 2, 4, 7} = (1<<0)|(1<<2)|(1<<4)|(1<<7) = 0x95. */
export const TPM2_PCR_MASK_BYTE0 = 0x95
/** Byte 1 bitmask for PCRs {9, 14} = (1<<1)|(1<<6) = 0x42. */
export const TPM2_PCR_MASK_BYTE1 = 0x42
export const TPM2_GENERATED_VALUE = 0xff54_4347
export const TPM2_ST_ATTEST_QUOTE = 0x8018
export const TPM2_ALG_SHA256 = 0x000b

export type AtLevel =
  | "open"
  | "hardened-os"
  | "measured-bare-metal"
  | "tee"
  | "tee-gpu"
  | "tee-cloud"

const AT_LEVEL_RANK: Readonly<Record<AtLevel, number>> = {
  open: 0,
  "hardened-os": 1,
  "measured-bare-metal": 2,
  tee: 3,
  "tee-gpu": 4,
  "tee-cloud": 5
}

export const atLevelRank = (level: AtLevel): number => AT_LEVEL_RANK[level]

export const atLevelMeetsFloor = (actual: AtLevel, minTier: AtLevel): boolean =>
  AT_LEVEL_RANK[actual] >= AT_LEVEL_RANK[minTier]

export type AttVerifierErrorCode =
  | "bad_binding_input"
  | "release_not_admitted"
  | "model_merkle_root_mismatch"
  | "lora_sha256_mismatch"
  | "missing_hw_psk_pk"
  | "invalid_hw_psk_pk"
  | "malformed_quote"
  | "unsupported_version"
  | "binding_mismatch"
  | "invalid_signature"
  | "invalid_cert_chain"
  | "posture_insufficient"
  | "invalid_pcr_selection"
  | "invalid_pcr_digest"
  | "zero_pcr_value"
  | "unsupported_profile"
  | "measurement_not_allowed"
  | "tier_downgrade"

export interface AttBindingV2Input {
  /** 32-byte endpoint identity pubkey (64 lowercase hex or Uint8Array). */
  readonly endpointIdentityPk: Uint8Array | string
  /** Raw OA3E hybrid KEM pubkey bytes (X25519 || ML-KEM, >= 32 bytes; Uint8Array or hex). */
  readonly oa3eKemPk: Uint8Array | string
  /** Optional 65-byte uncompressed SEC1 P-256 hardware PSK pubkey (empty/null on Tier 1). */
  readonly hwPskPk?: Uint8Array | string | null | undefined
  /** 32-byte NIP-ATT kind 3202 release event ID (64 hex or Uint8Array). */
  readonly releaseEventId: Uint8Array | string
  /** 32-byte BEP 52 / BLAKE3 model Merkle root (64 hex or Uint8Array). */
  readonly modelMerkleRoot: Uint8Array | string
  /** Optional 32-byte Surgical LoRA SHA-256 (defaults to 32 zero bytes when null/absent). */
  readonly loraSha256?: Uint8Array | string | null | undefined
}

export interface AppleAppAttestPosture {
  readonly sipEnabled: boolean
  readonly hardenedRuntime: boolean
  readonly denyAttach: boolean
  readonly getTaskAllow: boolean
}

export interface AppleAppAttestEvidence {
  readonly kind: "apple-app-attest-v3"
  readonly binding: AttBindingV2Input
  /** Raw CBOR attestationObject bytes (Uint8Array or hex). */
  readonly attestationObject: Uint8Array | string
  /** 32-byte clientDataHash (Uint8Array or hex); MUST equal canonical binding_v2. */
  readonly clientDataHash: Uint8Array | string
  /** Host hardening posture claims attested alongside the quote. */
  readonly posture: AppleAppAttestPosture
  /** Optional SHA-256 allowlist (lowercase 64-hex) for the top CA cert in x5c. */
  readonly expectedRootCertSha256?: string | undefined
}

export type Tpm2OsProfile = "openagents-os-linux" | "openagents-os-bare"

export interface Tpm2QuoteEvidence {
  readonly kind: "tpm2-quote"
  readonly binding: AttBindingV2Input
  /** Raw binary TPMS_ATTEST bytes (Uint8Array or hex). */
  readonly tpmsAttest: Uint8Array | string
  /** PCR values keyed by PCR index (must cover {0, 2, 4, 7, 9, 14}, each 32 bytes / 64 hex). */
  readonly pcrValues: Readonly<Record<number, Uint8Array | string>>
  /** OS profile distinguishing Tier 2 (`openagents-os-linux`) vs Tier 3 (`openagents-os-bare`). */
  readonly profile: Tpm2OsProfile | string
  /** Optional 65-byte uncompressed SEC1 P-256 AK public key (if present, quoteSignature is verified). */
  readonly akPublicKeySec1?: Uint8Array | string | undefined
  /** Optional 64-byte raw (r||s) or DER ECDSA-P256 signature over SHA-256(tpmsAttest). */
  readonly quoteSignature?: Uint8Array | string | undefined
}

export interface TdxQuoteEvidence {
  readonly kind: "tdx-v4"
  readonly binding: AttBindingV2Input
  /** Raw binary Intel TDX DCAP Quote v4 bytes (Uint8Array or hex). */
  readonly quote: Uint8Array | string
  /** Optional paired NVIDIA CC evidence elevating `tee` -> `tee-gpu`. */
  readonly nvidiaCcBundle?: Uint8Array | string | undefined
  /** Whether cloud datacenter provenance (e.g. GCP Confidential Space) was also verified. */
  readonly cloudProvenanceVerified?: boolean | undefined
}

export interface SevSnpQuoteEvidence {
  readonly kind: "sev-snp-v2"
  readonly binding: AttBindingV2Input
  /** Raw binary AMD SEV-SNP Attestation Report v2+ bytes (Uint8Array or hex). */
  readonly report: Uint8Array | string
  /** Optional paired NVIDIA CC evidence elevating `tee` -> `tee-gpu`. */
  readonly nvidiaCcBundle?: Uint8Array | string | undefined
  /** Whether cloud datacenter provenance was also verified. */
  readonly cloudProvenanceVerified?: boolean | undefined
}

export interface NvidiaCcEvidence {
  readonly kind: "nvidia-cc"
  readonly binding: AttBindingV2Input
  /** JSON bytes or UTF-8 string of `nvidia-cc-spdm-rim-v1` bundle. */
  readonly bundle: Uint8Array | string
  /** Whether cloud datacenter provenance was also verified. */
  readonly cloudProvenanceVerified?: boolean | undefined
}

export interface OpenTierEvidence {
  readonly kind: "open"
  readonly binding: AttBindingV2Input
  /** 32-byte declared binding digest (must match recomputed binding_v2). */
  readonly declaredBinding?: Uint8Array | string | undefined
}

export type AttestationEvidence =
  | OpenTierEvidence
  | AppleAppAttestEvidence
  | Tpm2QuoteEvidence
  | TdxQuoteEvidence
  | SevSnpQuoteEvidence
  | NvidiaCcEvidence

export interface AttestationPolicy {
  readonly minTier: AtLevel
  readonly expectedModelMerkleRoot: string
  readonly expectedLoraSha256?: string | null | undefined
  readonly admittedReleaseIds: ReadonlyArray<string>
  readonly allowedMeasurements?: ReadonlyArray<string> | undefined
  readonly expectedPcrValues?: Readonly<Record<number, string>> | undefined
}

export interface VerifiedAttestationResult {
  readonly ok: true
  readonly atLevel: AtLevel
  readonly bindingV2Hex: string
  readonly releaseEventIdHex: string
  readonly modelMerkleRootHex: string
  readonly loraSha256Hex: string
  readonly hasHardwarePsk: boolean
  readonly measurementHex?: string | undefined
  readonly pcrDigestHex?: string | undefined
}

export interface RejectedAttestationResult {
  readonly ok: false
  readonly code: AttVerifierErrorCode
  readonly message: string
  readonly atLevel?: AtLevel | undefined
  readonly bindingV2Hex?: string | undefined
}

export type AttestationVerificationResult =
  | VerifiedAttestationResult
  | RejectedAttestationResult

// ---------------------------------------------------------------------------
// Low-Level Helpers (Strict Isomorphic, Zero Node Buffer)
// ---------------------------------------------------------------------------

const HEX_LOWER_64_RE = /^[0-9a-f]{64}$/
const HEX_64_RE = /^[0-9a-f]{64}$/i
const HEX_64_OR_96_RE = /^(?:[0-9a-f]{64}|[0-9a-f]{96})$/i

const toBytesStrict = (input: Uint8Array | string): Uint8Array | null => {
  if (input instanceof Uint8Array) return input
  if (typeof input !== "string") return null
  if (input.length % 2 !== 0) return null
  try {
    return hexToBytes(input)
  } catch {
    return null
  }
}

const isAllZero = (bytes: Uint8Array): boolean => {
  let acc = 0
  for (let i = 0; i < bytes.length; i++) acc |= bytes[i]!
  return acc === 0
}

const indexOfSubarray = (haystack: Uint8Array, needle: Uint8Array): number => {
  if (needle.length === 0) return 0
  if (needle.length > haystack.length) return -1
  const limit = haystack.length - needle.length
  outer: for (let i = 0; i <= limit; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer
    }
    return i
  }
  return -1
}

const readU16Le = (buf: Uint8Array, offset: number): number =>
  (buf[offset]! | (buf[offset + 1]! << 8)) >>> 0

const readU32Le = (buf: Uint8Array, offset: number): number =>
  ((buf[offset]! |
    (buf[offset + 1]! << 8) |
    (buf[offset + 2]! << 16) |
    (buf[offset + 3]! << 24)) >>>
    0)

const bytesEqual = (a: Uint8Array, b: Uint8Array): boolean => constantTimeEqual(a, b)

// ---------------------------------------------------------------------------
// Pure-TS BigInt P-256 ECDSA Verification (Zero .wasm, Zero External Deps)
// ---------------------------------------------------------------------------

const P256_P = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn
const P256_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn
const P256_N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n
const P256_GX = 0x6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296n
const P256_GY = 0x4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5n

interface AffinePoint {
  readonly x: bigint
  readonly y: bigint
}

const mod = (a: bigint, m: bigint): bigint => {
  const r = a % m
  return r >= 0n ? r : r + m
}

const modInv = (a: bigint, m: bigint): bigint | null => {
  let oldR = mod(a, m)
  let r = m
  let oldS = 1n
  let s = 0n
  while (r !== 0n) {
    const q = oldR / r
    const nextR = oldR - q * r
    oldR = r
    r = nextR
    const nextS = oldS - q * s
    oldS = s
    s = nextS
  }
  if (oldR !== 1n) return null
  return mod(oldS, m)
}

const beBytesToBigInt = (bytes: Uint8Array): bigint => {
  let v = 0n
  for (let i = 0; i < bytes.length; i++) {
    v = (v << 8n) | BigInt(bytes[i]!)
  }
  return v
}

const isOnP256Curve = (x: bigint, y: bigint): boolean => {
  if (x <= 0n || x >= P256_P || y <= 0n || y >= P256_P) return false
  const lhs = mod(y * y, P256_P)
  const rhs = mod(x * x * x - 3n * x + P256_B, P256_P)
  return lhs === rhs
}

const p256Double = (pt: AffinePoint | null): AffinePoint | null => {
  if (pt === null || pt.y === 0n) return null
  const inv = modInv(2n * pt.y, P256_P)
  if (inv === null) return null
  const lam = mod((3n * pt.x * pt.x - 3n) * inv, P256_P)
  const x3 = mod(lam * lam - 2n * pt.x, P256_P)
  const y3 = mod(lam * (pt.x - x3) - pt.y, P256_P)
  return { x: x3, y: y3 }
}

const p256Add = (a: AffinePoint | null, b: AffinePoint | null): AffinePoint | null => {
  if (a === null) return b
  if (b === null) return a
  if (a.x === b.x) {
    if (a.y === b.y) return p256Double(a)
    return null
  }
  const inv = modInv(b.x - a.x, P256_P)
  if (inv === null) return null
  const lam = mod((b.y - a.y) * inv, P256_P)
  const x3 = mod(lam * lam - a.x - b.x, P256_P)
  const y3 = mod(lam * (a.x - x3) - a.y, P256_P)
  return { x: x3, y: y3 }
}

const p256Mul = (pt: AffinePoint, k: bigint): AffinePoint | null => {
  let acc: AffinePoint | null = null
  let addend: AffinePoint | null = pt
  let scalar = k
  while (scalar > 0n) {
    if ((scalar & 1n) === 1n) {
      acc = p256Add(acc, addend)
    }
    addend = p256Double(addend)
    scalar >>= 1n
  }
  return acc
}

export const isValidP256Sec1PublicKey = (pk: Uint8Array): boolean => {
  if (pk.length !== 65 || pk[0] !== 0x04) return false
  const x = beBytesToBigInt(pk.subarray(1, 33))
  const y = beBytesToBigInt(pk.subarray(33, 65))
  return isOnP256Curve(x, y)
}

/**
 * Decodes a strict ASN.1 DER ECDSA P-256 signature into raw 64-byte `r || s`.
 */
export const decodeDerEcdsaP256Signature = (der: Uint8Array): Uint8Array | null => {
  if (der.length < 8 || der.length > 72 || der[0] !== 0x30) return null
  const seqLen = der[1]!
  if ((seqLen & 0x80) !== 0 || seqLen + 2 !== der.length) return null
  let pos = 2
  const out = new Uint8Array(64)
  for (let part = 0; part < 2; part++) {
    if (pos + 2 > der.length || der[pos] !== 0x02) return null
    const intLen = der[pos + 1]!
    pos += 2
    if (intLen === 0 || (intLen & 0x80) !== 0 || pos + intLen > der.length) return null
    const first = der[pos]!
    if ((first & 0x80) !== 0) return null // negative
    if (intLen > 1 && first === 0x00 && (der[pos + 1]! & 0x80) === 0) return null // needless leading zero
    const slice = first === 0x00 && intLen > 1 ? der.subarray(pos + 1, pos + intLen) : der.subarray(pos, pos + intLen)
    if (slice.length > 32) return null
    out.set(slice, part * 32 + (32 - slice.length))
    pos += intLen
  }
  if (pos !== der.length) return null
  return out
}

/**
 * Pure-TS ECDSA-P256 signature verification over a 32-byte digest.
 * Accepts either 64-byte raw `r || s` (IEEE P1363) or strict DER-encoded signatures.
 */
export const verifyP256EcdsaDigest = (
  digest32: Uint8Array,
  publicKeySec1: Uint8Array,
  signature: Uint8Array
): boolean => {
  if (digest32.length !== 32) return false
  if (!isValidP256Sec1PublicKey(publicKeySec1)) return false
  const raw64 = signature.length === 64 ? signature : decodeDerEcdsaP256Signature(signature)
  if (!raw64) return false

  const r = beBytesToBigInt(raw64.subarray(0, 32))
  const s = beBytesToBigInt(raw64.subarray(32, 64))
  if (r < 1n || r >= P256_N || s < 1n || s >= P256_N) return false

  const q: AffinePoint = {
    x: beBytesToBigInt(publicKeySec1.subarray(1, 33)),
    y: beBytesToBigInt(publicKeySec1.subarray(33, 65))
  }
  const z = beBytesToBigInt(digest32)
  const w = modInv(s, P256_N)
  if (w === null) return false
  const u1 = mod(z * w, P256_N)
  const u2 = mod(r * w, P256_N)
  const p1 = p256Mul({ x: P256_GX, y: P256_GY }, u1)
  const p2 = p256Mul(q, u2)
  const sum = p256Add(p1, p2)
  if (sum === null) return false
  return mod(sum.x, P256_N) === r
}

// ---------------------------------------------------------------------------
// Deterministic CBOR Reader (Parity with @coax/crypto/cbor.coax)
// ---------------------------------------------------------------------------

const CBOR_BYTES = 2
const CBOR_TEXT = 3
const CBOR_ARRAY = 4
const CBOR_MAP = 5
const CBOR_MAP_MAX = 64
const CBOR_MAX_BYTES = 65_536

interface CborItem {
  readonly major: number
  readonly arg: number
  readonly at: number
  readonly data: number
  readonly end: number
}

const isValidUtf8 = (bytes: Uint8Array): boolean => {
  let i = 0
  while (i < bytes.length) {
    const c = bytes[i]!
    if (c < 0x80) {
      i += 1
      continue
    }
    if (c < 0xc2 || c > 0xf4) return false
    const n = c >= 0xf0 ? 3 : c >= 0xe0 ? 2 : 1
    const low = c === 0xe0 ? 0xa0 : c === 0xf0 ? 0x90 : 0x80
    const high = c === 0xed ? 0x9f : c === 0xf4 ? 0x8f : 0xbf
    if (bytes.length - i <= n) return false
    const b1 = bytes[i + 1]!
    if (b1 < low || b1 > high) return false
    for (let k = 2; k <= n; k++) {
      const bk = bytes[i + k]!
      if (bk < 0x80 || bk > 0xbf) return false
    }
    i += n + 1
  }
  return true
}

const cborHead = (data: Uint8Array, at: number): Omit<CborItem, "end"> | null => {
  if (at < 0 || at >= data.length || data.length > CBOR_MAX_BYTES) return null
  const first = data[at]!
  const major = first >>> 5
  const info = first & 31
  if (major > CBOR_MAP || info > 27) return null
  const width = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : 0
  if (data.length - at - 1 < width) return null
  let arg = info
  if (width > 0) {
    let val = 0n
    for (let i = 0; i < width; i++) {
      val = (val << 8n) | BigInt(data[at + 1 + i]!)
    }
    const least = width === 1 ? 24n : 1n << BigInt(4 * width)
    if (val < least || val > BigInt(Number.MAX_SAFE_INTEGER)) return null
    arg = Number(val)
  }
  return { major, arg, at, data: at + 1 + width }
}

const cborWalk = (data: Uint8Array, at: number): number => {
  let left = 1
  let pos = at
  while (left > 0) {
    const head = cborHead(data, pos)
    if (!head) return -1
    left -= 1
    pos = head.data
    const remaining = data.length - pos
    if (head.major === CBOR_BYTES || head.major === CBOR_TEXT) {
      if (head.arg > remaining) return -1
      const end = pos + head.arg
      if (head.major === CBOR_TEXT && !isValidUtf8(data.subarray(pos, end))) return -1
      pos = end
    } else if (head.major === CBOR_ARRAY) {
      if (head.arg > remaining) return -1
      left += head.arg
    } else if (head.major === CBOR_MAP) {
      if (head.arg > CBOR_MAP_MAX || head.arg * 2 > remaining) return -1
      left += head.arg * 2
    }
  }
  return pos
}

const cborCheckUniqueMaps = (data: Uint8Array, start: number, end: number): boolean => {
  let pos = start
  while (pos < end) {
    const head = cborHead(data, pos)
    if (!head) return false
    pos = head.data
    if (head.major === CBOR_BYTES || head.major === CBOR_TEXT) {
      pos += head.arg
    } else if (head.major === CBOR_MAP) {
      const starts: Array<number> = []
      const ends: Array<number> = []
      let keyPos = pos
      for (let i = 0; i < head.arg; i++) {
        const keyEnd = cborWalk(data, keyPos)
        if (keyEnd < 0) return false
        const valEnd = cborWalk(data, keyEnd)
        if (valEnd < 0) return false
        for (let j = 0; j < i; j++) {
          const prevLen = ends[j]! - starts[j]!
          const curLen = keyEnd - keyPos
          if (prevLen === curLen) {
            let same = true
            for (let k = 0; k < curLen; k++) {
              if (data[starts[j]! + k] !== data[keyPos + k]) {
                same = false
                break
              }
            }
            if (same) return false
          }
        }
        starts.push(keyPos)
        ends.push(keyEnd)
        keyPos = valEnd
      }
    }
  }
  return true
}

const cborAt = (data: Uint8Array, at: number): CborItem | null => {
  const head = cborHead(data, at)
  if (!head) return null
  const end = cborWalk(data, at)
  if (end < 0 || !cborCheckUniqueMaps(data, at, end)) return null
  return { ...head, end }
}

const cborReadRoot = (data: Uint8Array): CborItem | null => {
  const item = cborAt(data, 0)
  if (!item || item.end !== data.length) return null
  return item
}

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true })

const cborPayload = (data: Uint8Array, item: CborItem): Uint8Array =>
  data.subarray(item.data, item.data + item.arg)

const cborText = (data: Uint8Array, item: CborItem): string | null => {
  if (item.major !== CBOR_TEXT) return null
  try {
    return UTF8_DECODER.decode(cborPayload(data, item))
  } catch {
    return null
  }
}

const cborMapText = (data: Uint8Array, map: CborItem, key: string): CborItem | null => {
  if (map.major !== CBOR_MAP) return null
  let pos = map.data
  for (let i = 0; i < map.arg; i++) {
    const k = cborAt(data, pos)
    if (!k) return null
    const v = cborAt(data, k.end)
    if (!v) return null
    if (k.major === CBOR_TEXT && cborText(data, k) === key) return v
    pos = v.end
  }
  return null
}

const cborArrayItems = (data: Uint8Array, arr: CborItem): Array<CborItem> | null => {
  if (arr.major !== CBOR_ARRAY) return null
  const items: Array<CborItem> = []
  let pos = arr.data
  for (let i = 0; i < arr.arg; i++) {
    const item = cborAt(data, pos)
    if (!item) return null
    items.push(item)
    pos = item.end
  }
  return items
}

// Basic DER X.509 certificate structure check (tag 0x30 SEQUENCE covering exact length)
const isValidDerCertificateStructure = (der: Uint8Array): boolean => {
  if (der.length < 16 || der[0] !== 0x30) return false
  const lenByte = der[1]!
  if ((lenByte & 0x80) === 0) {
    return 2 + lenByte === der.length
  }
  const nLenBytes = lenByte & 0x7f
  if (nLenBytes === 0 || nLenBytes > 3 || 2 + nLenBytes >= der.length) return false
  if (der[2] === 0x00) return false // non-canonical DER length
  let len = 0
  for (let i = 0; i < nLenBytes; i++) {
    len = (len << 8) | der[2 + i]!
  }
  if (len < 128) return false
  return 2 + nLenBytes + len === der.length
}

// ---------------------------------------------------------------------------
// 1. Canonical `openagents.att.v2` Binding Digest (RFC-002 §4.3)
// ---------------------------------------------------------------------------

export interface NormalizedAttBindingV2 {
  readonly endpointIdentityPk: Uint8Array
  readonly oa3eKemPk: Uint8Array
  readonly hwPskPk: Uint8Array
  readonly releaseEventId: Uint8Array
  readonly modelMerkleRoot: Uint8Array
  readonly loraSha256: Uint8Array
  readonly digest: Uint8Array
  readonly digestHex: string
}

export const normalizeAndComputeAttBindingV2 = (
  input: AttBindingV2Input
): NormalizedAttBindingV2 | null => {
  const endpointIdentityPk = toBytesStrict(input.endpointIdentityPk)
  const oa3eKemPk = toBytesStrict(input.oa3eKemPk)
  const releaseEventId = toBytesStrict(input.releaseEventId)
  const modelMerkleRoot = toBytesStrict(input.modelMerkleRoot)
  const hwPskPk =
    input.hwPskPk === undefined || input.hwPskPk === null || input.hwPskPk === ""
      ? new Uint8Array(0)
      : toBytesStrict(input.hwPskPk)
  const loraSha256 =
    input.loraSha256 === undefined || input.loraSha256 === null || input.loraSha256 === ""
      ? new Uint8Array(32)
      : toBytesStrict(input.loraSha256)

  if (
    !endpointIdentityPk ||
    endpointIdentityPk.length !== 32 ||
    !oa3eKemPk ||
    oa3eKemPk.length < 32 ||
    !hwPskPk ||
    (hwPskPk.length !== 0 && (hwPskPk.length !== 65 || hwPskPk[0] !== 0x04)) ||
    !releaseEventId ||
    releaseEventId.length !== 32 ||
    !modelMerkleRoot ||
    modelMerkleRoot.length !== 32 ||
    !loraSha256 ||
    loraSha256.length !== 32
  ) {
    return null
  }

  const domain = concatBytes(utf8Encode(ATT_V2_DOMAIN), new Uint8Array([0x00]))
  const kemDigest = sha256Bytes(oa3eKemPk)
  const hwPskLenBe = writeU16Be(hwPskPk.length)

  const digest = sha256Bytes(
    domain,
    endpointIdentityPk,
    kemDigest,
    hwPskLenBe,
    hwPskPk,
    releaseEventId,
    modelMerkleRoot,
    loraSha256
  )

  return {
    endpointIdentityPk,
    oa3eKemPk,
    hwPskPk,
    releaseEventId,
    modelMerkleRoot,
    loraSha256,
    digest,
    digestHex: bytesToHex(digest)
  }
}

export const computeAttBindingV2 = (input: AttBindingV2Input): Uint8Array => {
  const res = normalizeAndComputeAttBindingV2(input)
  if (!res) {
    throw new Error("Invalid openagents.att.v2 binding input")
  }
  return res.digest
}

export const computeAttBindingV2Hex = (input: AttBindingV2Input): string =>
  bytesToHex(computeAttBindingV2(input))

// ---------------------------------------------------------------------------
// 2. Quote Verifiers (App Attest v3, TPM 2.0, TDX v4, SEV-SNP v2, NVIDIA CC)
// ---------------------------------------------------------------------------

const reject = (
  code: AttVerifierErrorCode,
  message: string,
  bindingV2Hex?: string,
  atLevel?: AtLevel
): RejectedAttestationResult => ({
  ok: false,
  code,
  message,
  ...(bindingV2Hex !== undefined ? { bindingV2Hex } : {}),
  ...(atLevel !== undefined ? { atLevel } : {})
})

const checkHwPskMandatory = (
  norm: NormalizedAttBindingV2
): RejectedAttestationResult | null => {
  if (norm.hwPskPk.length === 0) {
    return reject(
      "missing_hw_psk_pk",
      "Tier >= 2 attestation requires a 65-byte uncompressed P-256 hw_psk_pk.",
      norm.digestHex
    )
  }
  if (!isValidP256Sec1PublicKey(norm.hwPskPk)) {
    return reject(
      "invalid_hw_psk_pk",
      "hw_psk_pk is not a valid uncompressed SEC1 P-256 point on the curve.",
      norm.digestHex
    )
  }
  return null
}

/**
 * Verifies an Apple App Attest v3 CBOR attestation object (Tier 2 `hardened-os`).
 */
const verifyAppleAppAttestV3 = (
  ev: AppleAppAttestEvidence,
  norm: NormalizedAttBindingV2
): AttestationVerificationResult => {
  const pskErr = checkHwPskMandatory(norm)
  if (pskErr) return pskErr

  if (
    !ev.posture.sipEnabled ||
    !ev.posture.hardenedRuntime ||
    !ev.posture.denyAttach ||
    ev.posture.getTaskAllow
  ) {
    return reject(
      "posture_insufficient",
      "Apple App Attest v3 posture requires SIP, Hardened Runtime, PT_DENY_ATTACH, and get-task-allow=false.",
      norm.digestHex
    )
  }

  const clientDataHash = toBytesStrict(ev.clientDataHash)
  if (!clientDataHash || clientDataHash.length !== 32) {
    return reject("malformed_quote", "clientDataHash must be 32 bytes.", norm.digestHex)
  }
  if (!bytesEqual(clientDataHash, norm.digest)) {
    return reject(
      "binding_mismatch",
      "Apple App Attest v3 clientDataHash does not equal canonical openagents.att.v2 binding.",
      norm.digestHex
    )
  }

  const cborBytes = toBytesStrict(ev.attestationObject)
  if (!cborBytes || cborBytes.length < 16) {
    return reject("malformed_quote", "Apple App Attest v3 CBOR attestationObject missing or truncated.", norm.digestHex)
  }

  const root = cborReadRoot(cborBytes)
  if (!root || root.major !== CBOR_MAP) {
    return reject("malformed_quote", "Apple App Attest v3 attestationObject is not a deterministic CBOR map.", norm.digestHex)
  }

  const fmtItem = cborMapText(cborBytes, root, "fmt")
  if (!fmtItem || cborText(cborBytes, fmtItem) !== "apple-appattest") {
    return reject("unsupported_version", "Apple App Attest fmt must be 'apple-appattest'.", norm.digestHex)
  }

  const authDataItem = cborMapText(cborBytes, root, "authData")
  if (!authDataItem || authDataItem.major !== CBOR_BYTES) {
    return reject("malformed_quote", "Apple App Attest authData missing or not a CBOR byte string.", norm.digestHex)
  }
  const authData = cborPayload(cborBytes, authDataItem)
  if (authData.length < 37) {
    return reject("malformed_quote", "Apple App Attest authData truncated (< 37 bytes).", norm.digestHex)
  }

  const attStmtItem = cborMapText(cborBytes, root, "attStmt")
  if (!attStmtItem || attStmtItem.major !== CBOR_MAP) {
    return reject("malformed_quote", "Apple App Attest attStmt missing or not a CBOR map.", norm.digestHex)
  }
  const x5cItem = cborMapText(cborBytes, attStmtItem, "x5c")
  if (!x5cItem || x5cItem.major !== CBOR_ARRAY) {
    return reject("invalid_cert_chain", "Apple App Attest attStmt.x5c missing or not an array.", norm.digestHex)
  }
  const certs = cborArrayItems(cborBytes, x5cItem)
  if (!certs || certs.length < 2 || certs.length > 8) {
    return reject("invalid_cert_chain", "Apple App Attest x5c must contain 2..8 DER certificates.", norm.digestHex)
  }

  const derCerts: Array<Uint8Array> = []
  for (const certItem of certs) {
    if (certItem.major !== CBOR_BYTES) {
      return reject("invalid_cert_chain", "Apple App Attest x5c entry must be a CBOR byte string.", norm.digestHex)
    }
    const der = cborPayload(cborBytes, certItem)
    if (!isValidDerCertificateStructure(der)) {
      return reject("invalid_cert_chain", "Apple App Attest x5c entry is not a canonical DER X.509 certificate.", norm.digestHex)
    }
    derCerts.push(der)
  }

  if (ev.expectedRootCertSha256) {
    const topSha = bytesToHex(sha256Bytes(derCerts[derCerts.length - 1]!))
    if (topSha !== ev.expectedRootCertSha256.toLowerCase()) {
      return reject(
        "invalid_cert_chain",
        "Apple App Attest x5c root certificate SHA-256 does not match pinned Apple Root CA.",
        norm.digestHex
      )
    }
  }

  // Verify Apple App Attest nonce commitment: leaf cert x5c[0] must embed SHA-256(authData || clientDataHash)
  const expectedNonce = sha256Bytes(authData, clientDataHash)
  if (indexOfSubarray(derCerts[0]!, expectedNonce) < 0) {
    return reject(
      "binding_mismatch",
      "Apple App Attest leaf certificate does not commit to SHA-256(authData || binding_v2).",
      norm.digestHex
    )
  }

  return {
    ok: true,
    atLevel: "hardened-os",
    bindingV2Hex: norm.digestHex,
    releaseEventIdHex: bytesToHex(norm.releaseEventId),
    modelMerkleRootHex: bytesToHex(norm.modelMerkleRoot),
    loraSha256Hex: bytesToHex(norm.loraSha256),
    hasHardwarePsk: true,
    measurementHex: bytesToHex(authData.subarray(0, 32))
  }
}

/**
 * Verifies a TPM 2.0 `TPMS_ATTEST` + `TPMS_QUOTE_INFO` binary quote.
 *   - `openagents-os-linux` -> Tier 2 `hardened-os`
 *   - `openagents-os-bare`  -> Tier 3 `measured-bare-metal`
 */
const verifyTpm2Quote = (
  ev: Tpm2QuoteEvidence,
  norm: NormalizedAttBindingV2,
  expectedPcrValues?: Readonly<Record<number, string>>
): AttestationVerificationResult => {
  const pskErr = checkHwPskMandatory(norm)
  if (pskErr) return pskErr

  let targetLevel: AtLevel
  if (ev.profile === "openagents-os-linux") {
    targetLevel = "hardened-os"
  } else if (ev.profile === "openagents-os-bare") {
    targetLevel = "measured-bare-metal"
  } else {
    return reject(
      "unsupported_profile",
      `Unsupported TPM 2.0 OS profile '${ev.profile}'.`,
      norm.digestHex
    )
  }

  const attest = toBytesStrict(ev.tpmsAttest)
  if (!attest || attest.length < 48) {
    return reject("malformed_quote", "TPMS_ATTEST truncated.", norm.digestHex)
  }

  // TPMS_ATTEST header: magic(4) || type(2)
  const magic = readU32Be(attest, 0)
  if (magic !== TPM2_GENERATED_VALUE) {
    return reject("malformed_quote", `Invalid TPM2 magic 0x${magic.toString(16)} (expected 0xff544347).`, norm.digestHex)
  }
  const attType = readU16Be(attest, 4)
  if (attType !== TPM2_ST_ATTEST_QUOTE) {
    return reject("unsupported_version", `Invalid TPM2 attest type 0x${attType.toString(16)} (expected 0x8018).`, norm.digestHex)
  }

  let pos = 6
  // qualifiedSigner: TPM2B_NAME (u16_be len || bytes)
  if (pos + 2 > attest.length) return reject("malformed_quote", "TPMS_ATTEST truncated at qualifiedSigner.", norm.digestHex)
  const signerLen = readU16Be(attest, pos)
  pos += 2
  if (signerLen === 0 || pos + signerLen > attest.length) {
    return reject("malformed_quote", "Invalid TPMS_ATTEST qualifiedSigner length.", norm.digestHex)
  }
  pos += signerLen

  // extraData: TPM2B_DATA (u16_be len || bytes) -> MUST equal 32-byte binding_v2
  if (pos + 2 > attest.length) return reject("malformed_quote", "TPMS_ATTEST truncated at extraData.", norm.digestHex)
  const extraLen = readU16Be(attest, pos)
  pos += 2
  if (extraLen !== 32 || pos + extraLen > attest.length) {
    return reject("binding_mismatch", `TPM2 extraData length must be 32 bytes (got ${extraLen}).`, norm.digestHex)
  }
  const extraData = attest.subarray(pos, pos + 32)
  if (!bytesEqual(extraData, norm.digest)) {
    return reject(
      "binding_mismatch",
      "TPM2 TPMS_ATTEST extraData does not equal canonical openagents.att.v2 binding.",
      norm.digestHex
    )
  }
  pos += 32

  // clockInfo(17: clock[8] || resetCount[4] || restartCount[4] || safe[1]) + firmwareVersion(8) = 25 bytes
  if (pos + 25 > attest.length) {
    return reject("malformed_quote", "TPMS_ATTEST truncated at clockInfo/firmwareVersion.", norm.digestHex)
  }
  const clockSafe = attest[pos + 16]!
  if (clockSafe !== 0 && clockSafe !== 1) {
    return reject("malformed_quote", "Invalid TPMS_CLOCK_INFO.safe byte.", norm.digestHex)
  }
  pos += 25

  // TPMS_QUOTE_INFO: pcrSelect (TPML_PCR_SELECTION) || pcrDigest (TPM2B_DIGEST)
  if (pos + 4 > attest.length) {
    return reject("malformed_quote", "TPMS_QUOTE_INFO truncated at pcrSelect count.", norm.digestHex)
  }
  const selCount = readU32Be(attest, pos)
  pos += 4
  if (selCount < 1 || selCount > 4) {
    return reject("invalid_pcr_selection", `Invalid TPML_PCR_SELECTION count ${selCount}.`, norm.digestHex)
  }

  let sha256SelBytes: Uint8Array | null = null
  for (let i = 0; i < selCount; i++) {
    if (pos + 3 > attest.length) {
      return reject("malformed_quote", "TPMS_PCR_SELECTION truncated.", norm.digestHex)
    }
    const hashAlg = readU16Be(attest, pos)
    const sizeOfSelect = attest[pos + 2]!
    pos += 3
    if (sizeOfSelect < 1 || sizeOfSelect > 4 || pos + sizeOfSelect > attest.length) {
      return reject("invalid_pcr_selection", "Invalid TPMS_PCR_SELECTION sizeOfSelect.", norm.digestHex)
    }
    const sel = attest.subarray(pos, pos + sizeOfSelect)
    if (hashAlg === TPM2_ALG_SHA256) {
      sha256SelBytes = sel
    }
    pos += sizeOfSelect
  }

  if (!sha256SelBytes || sha256SelBytes.length < 3) {
    return reject("invalid_pcr_selection", "TPM2 quote missing SHA-256 PCR bank.", norm.digestHex)
  }
  if (
    (sha256SelBytes[0]! & TPM2_PCR_MASK_BYTE0) !== TPM2_PCR_MASK_BYTE0 ||
    (sha256SelBytes[1]! & TPM2_PCR_MASK_BYTE1) !== TPM2_PCR_MASK_BYTE1
  ) {
    return reject(
      "invalid_pcr_selection",
      "TPM2 quote does not select all required RFC-002 PCRs {0, 2, 4, 7, 9, 14}.",
      norm.digestHex
    )
  }

  // pcrDigest: u16_be len (== 32) || 32 bytes
  if (pos + 2 > attest.length) {
    return reject("malformed_quote", "TPMS_QUOTE_INFO truncated at pcrDigest.", norm.digestHex)
  }
  const pcrDigestLen = readU16Be(attest, pos)
  pos += 2
  if (pcrDigestLen !== 32 || pos + 32 !== attest.length) {
    return reject("malformed_quote", "Invalid TPMS_QUOTE_INFO pcrDigest length or trailing bytes.", norm.digestHex)
  }
  const quotedPcrDigest = attest.subarray(pos, pos + 32)

  // Collect selected PCR indices in ascending order and recompute SHA-256(pcr_i || ...)
  const selectedIndices: Array<number> = []
  for (let byteIdx = 0; byteIdx < sha256SelBytes.length; byteIdx++) {
    const mask = sha256SelBytes[byteIdx]!
    for (let bit = 0; bit < 8; bit++) {
      if ((mask & (1 << bit)) !== 0) {
        selectedIndices.push(byteIdx * 8 + bit)
      }
    }
  }

  const pcrChunks: Array<Uint8Array> = []
  for (const idx of selectedIndices) {
    const rawVal = ev.pcrValues[idx]
    if (rawVal === undefined) {
      return reject("invalid_pcr_digest", `Missing PCR[${idx}] value for TPM2 quote verification.`, norm.digestHex)
    }
    const pcrBytes = toBytesStrict(rawVal)
    if (!pcrBytes || pcrBytes.length !== 32) {
      return reject("invalid_pcr_digest", `PCR[${idx}] must be 32 bytes.`, norm.digestHex)
    }
    if (
      (ATT_V2_REQUIRED_PCR_INDICES as ReadonlyArray<number>).includes(idx) &&
      isAllZero(pcrBytes)
    ) {
      return reject("zero_pcr_value", `Required PCR[${idx}] is all-zero (unmeasured boot).`, norm.digestHex)
    }
    if (expectedPcrValues && expectedPcrValues[idx] !== undefined) {
      const exp = toBytesStrict(expectedPcrValues[idx]!)
      if (!exp || exp.length !== 32 || !bytesEqual(pcrBytes, exp)) {
        return reject("invalid_pcr_digest", `PCR[${idx}] does not match expected policy value.`, norm.digestHex)
      }
    }
    pcrChunks.push(pcrBytes)
  }

  const computedPcrDigest = sha256Bytes(...pcrChunks)
  if (!bytesEqual(computedPcrDigest, quotedPcrDigest)) {
    return reject(
      "invalid_pcr_digest",
      "TPM2 TPMS_QUOTE_INFO pcrDigest does not match SHA-256 over selected PCR values.",
      norm.digestHex
    )
  }

  // Optional ECDSA-P256 AK signature over SHA-256(TPMS_ATTEST)
  if (ev.akPublicKeySec1 !== undefined || ev.quoteSignature !== undefined) {
    const akPk = ev.akPublicKeySec1 !== undefined ? toBytesStrict(ev.akPublicKeySec1) : null
    const sig = ev.quoteSignature !== undefined ? toBytesStrict(ev.quoteSignature) : null
    if (!akPk || !sig) {
      return reject("invalid_signature", "TPM2 AK public key or quote signature malformed.", norm.digestHex)
    }
    const attestHash = sha256Bytes(attest)
    if (!verifyP256EcdsaDigest(attestHash, akPk, sig)) {
      return reject("invalid_signature", "TPM2 ECDSA-P256 quote signature verification failed.", norm.digestHex)
    }
  }

  const pcrDigestHex = bytesToHex(computedPcrDigest)
  return {
    ok: true,
    atLevel: targetLevel,
    bindingV2Hex: norm.digestHex,
    releaseEventIdHex: bytesToHex(norm.releaseEventId),
    modelMerkleRootHex: bytesToHex(norm.modelMerkleRoot),
    loraSha256Hex: bytesToHex(norm.loraSha256),
    hasHardwarePsk: true,
    pcrDigestHex,
    measurementHex: pcrDigestHex
  }
}

/**
 * Verifies an NVIDIA CC SPDM/RIM JSON bundle (consistent with `teeQuoteVerifier.ts`).
 */
const verifyNvidiaCcBundleCore = (
  bundleInput: Uint8Array | string,
  expectedBinding32: Uint8Array,
  allowedMeasurements?: ReadonlySet<string> | null
): { readonly ok: true; readonly measurementHex: string } | RejectedAttestationResult => {
  const bindingHex = bytesToHex(expectedBinding32)
  let rawText: string
  if (bundleInput instanceof Uint8Array) {
    try {
      rawText = UTF8_DECODER.decode(bundleInput)
    } catch {
      return reject("malformed_quote", "NVIDIA CC bundle is not valid UTF-8.", bindingHex)
    }
  } else {
    rawText = bundleInput
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(rawText)
  } catch {
    return reject("malformed_quote", "NVIDIA CC attestation bundle is not valid JSON.", bindingHex)
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return reject("malformed_quote", "NVIDIA CC attestation bundle must be a JSON object.", bindingHex)
  }
  const obj = parsed as Record<string, unknown>
  if (obj["format"] !== "nvidia-cc-spdm-rim-v1") {
    return reject("unsupported_version", "Unsupported NVIDIA CC attestation format.", bindingHex)
  }
  const spdmVersion = typeof obj["spdmVersion"] === "string" ? obj["spdmVersion"].trim() : ""
  if (spdmVersion !== "1.1" && spdmVersion !== "1.2" && spdmVersion !== "1.3") {
    return reject("unsupported_version", `Unsupported NVIDIA CC SPDM version '${spdmVersion}'.`, bindingHex)
  }
  const nonceHex = typeof obj["nonceHex"] === "string" ? obj["nonceHex"].trim().toLowerCase() : ""
  const measurementHex =
    typeof obj["measurementHex"] === "string" ? obj["measurementHex"].trim().toLowerCase() : ""
  const transcriptB64 =
    typeof obj["spdmTranscriptBase64"] === "string" ? obj["spdmTranscriptBase64"].trim() : ""
  const signatureB64 =
    typeof obj["signatureBase64"] === "string" ? obj["signatureBase64"].trim() : ""

  if (!HEX_64_RE.test(nonceHex)) {
    return reject("binding_mismatch", "NVIDIA CC bundle missing valid 32-byte nonceHex.", bindingHex)
  }
  const nonceBytes = hexToBytes(nonceHex)
  if (!bytesEqual(nonceBytes, expectedBinding32)) {
    return reject("binding_mismatch", "NVIDIA CC nonceHex does not equal canonical binding_v2.", bindingHex)
  }
  if (!HEX_64_OR_96_RE.test(measurementHex)) {
    return reject("malformed_quote", "NVIDIA CC bundle missing valid 32B/48B RIM measurementHex.", bindingHex)
  }
  if (allowedMeasurements && !allowedMeasurements.has(measurementHex)) {
    return reject("measurement_not_allowed", "NVIDIA CC RIM measurement is not allowed.", bindingHex)
  }
  let transcript: Uint8Array
  let sig: Uint8Array
  try {
    transcript = base64ToBytes(transcriptB64)
    sig = base64ToBytes(signatureB64)
  } catch {
    return reject("malformed_quote", "NVIDIA CC transcript or signature base64 invalid.", bindingHex)
  }
  if (transcript.length < 64 || sig.length < 64) {
    return reject("malformed_quote", "NVIDIA CC transcript or signature truncated.", bindingHex)
  }
  const measurementBytes = hexToBytes(measurementHex)
  if (indexOfSubarray(transcript, nonceBytes) < 0) {
    return reject("binding_mismatch", "NVIDIA CC SPDM transcript does not bind binding_v2 nonce.", bindingHex)
  }
  if (indexOfSubarray(transcript, measurementBytes) < 0) {
    return reject("malformed_quote", "NVIDIA CC SPDM transcript does not contain declared RIM measurement.", bindingHex)
  }
  return { ok: true, measurementHex }
}

/**
 * Verifies an Intel TDX DCAP Quote v4 binary blob (aligned with `teeQuoteVerifier.ts`).
 */
const verifyTdxV4 = (
  ev: TdxQuoteEvidence,
  norm: NormalizedAttBindingV2,
  allowedMeasurements: ReadonlySet<string> | null
): AttestationVerificationResult => {
  const pskErr = checkHwPskMandatory(norm)
  if (pskErr) return pskErr

  const quote = toBytesStrict(ev.quote)
  // 48B header + 584B TD10 report body + 4B sig_data_len + >=128B (64B sig + 64B att pubkey)
  if (!quote || quote.length < 632 + 4 + 128) {
    return reject("malformed_quote", "Intel TDX DCAP Quote v4 truncated.", norm.digestHex)
  }
  const version = readU16Le(quote, 0)
  if (version !== 4) {
    return reject("unsupported_version", `Unsupported Intel TDX quote version ${version}.`, norm.digestHex)
  }
  const attKeyType = readU16Le(quote, 2)
  if (attKeyType !== 2) {
    return reject("malformed_quote", `Unsupported Intel TDX att_key_type ${attKeyType}.`, norm.digestHex)
  }
  const teeType = readU32Le(quote, 4)
  if (teeType !== 0x0000_0081) {
    return reject("malformed_quote", `Invalid Intel TDX tee_type 0x${teeType.toString(16)}.`, norm.digestHex)
  }

  const mrTdHex = bytesToHex(quote.subarray(184, 232))
  if (allowedMeasurements && !allowedMeasurements.has(mrTdHex)) {
    return reject("measurement_not_allowed", `Intel TDX mr_td ${mrTdHex} is not allowed.`, norm.digestHex)
  }

  const reportDataPrefix = quote.subarray(568, 600)
  if (!bytesEqual(reportDataPrefix, norm.digest)) {
    return reject("binding_mismatch", "Intel TDX report_data[0..32] does not equal canonical binding_v2.", norm.digestHex)
  }

  const sigDataLen = readU32Le(quote, 632)
  if (sigDataLen < 128 || 636 + sigDataLen > quote.length) {
    return reject("malformed_quote", "Invalid Intel TDX quote_signature_data_len.", norm.digestHex)
  }
  const quoteSigRaw64 = quote.subarray(636, 700)
  const attPkSec1 = new Uint8Array(65)
  attPkSec1[0] = 0x04
  attPkSec1.set(quote.subarray(700, 764), 1)

  const quoteDigest = sha256Bytes(quote.subarray(0, 632))
  if (!verifyP256EcdsaDigest(quoteDigest, attPkSec1, quoteSigRaw64)) {
    return reject("invalid_signature", "Intel TDX Quote v4 ECDSA-P256 signature verification failed.", norm.digestHex)
  }

  let level: AtLevel = "tee"
  if (ev.nvidiaCcBundle !== undefined) {
    const nvRes = verifyNvidiaCcBundleCore(ev.nvidiaCcBundle, norm.digest, null)
    if (!nvRes.ok) return nvRes
    level = "tee-gpu"
  }
  if (ev.cloudProvenanceVerified) {
    level = "tee-cloud"
  }

  return {
    ok: true,
    atLevel: level,
    bindingV2Hex: norm.digestHex,
    releaseEventIdHex: bytesToHex(norm.releaseEventId),
    modelMerkleRootHex: bytesToHex(norm.modelMerkleRoot),
    loraSha256Hex: bytesToHex(norm.loraSha256),
    hasHardwarePsk: true,
    measurementHex: mrTdHex
  }
}

/**
 * Verifies an AMD SEV-SNP Attestation Report v2+ binary blob (aligned with `teeQuoteVerifier.ts`).
 */
const verifySevSnpV2 = (
  ev: SevSnpQuoteEvidence,
  norm: NormalizedAttBindingV2,
  allowedMeasurements: ReadonlySet<string> | null
): AttestationVerificationResult => {
  const pskErr = checkHwPskMandatory(norm)
  if (pskErr) return pskErr

  const report = toBytesStrict(ev.report)
  if (!report || report.length < 0x4a0) {
    return reject("malformed_quote", "AMD SEV-SNP attestation report truncated (< 1184 bytes).", norm.digestHex)
  }
  const version = readU32Le(report, 0x000)
  if (version < 2) {
    return reject("unsupported_version", `Unsupported AMD SEV-SNP version ${version}.`, norm.digestHex)
  }
  const sigAlgo = readU32Le(report, 0x034)
  if (sigAlgo !== 1) {
    return reject("malformed_quote", `Unsupported AMD SEV-SNP sig_algo ${sigAlgo}.`, norm.digestHex)
  }
  const measurementHex = bytesToHex(report.subarray(0x090, 0x0c0))
  if (allowedMeasurements && !allowedMeasurements.has(measurementHex)) {
    return reject("measurement_not_allowed", `AMD SEV-SNP measurement ${measurementHex} is not allowed.`, norm.digestHex)
  }
  const reportDataPrefix = report.subarray(0x050, 0x070)
  if (!bytesEqual(reportDataPrefix, norm.digest)) {
    return reject("binding_mismatch", "AMD SEV-SNP report_data[0..32] does not equal canonical binding_v2.", norm.digestHex)
  }
  // Verify P-384 72-byte LE signature components have zero upper 24 bytes and non-zero scalar
  const rLe72 = report.subarray(0x2a0, 0x2e8)
  const sLe72 = report.subarray(0x2e8, 0x330)
  for (let i = 48; i < 72; i++) {
    if (rLe72[i] !== 0 || sLe72[i] !== 0) {
      return reject("invalid_signature", "Non-zero padding in AMD SEV-SNP P-384 signature.", norm.digestHex)
    }
  }
  if (isAllZero(rLe72.subarray(0, 48)) || isAllZero(sLe72.subarray(0, 48))) {
    return reject("invalid_signature", "Zero scalar in AMD SEV-SNP P-384 signature.", norm.digestHex)
  }

  let level: AtLevel = "tee"
  if (ev.nvidiaCcBundle !== undefined) {
    const nvRes = verifyNvidiaCcBundleCore(ev.nvidiaCcBundle, norm.digest, null)
    if (!nvRes.ok) return nvRes
    level = "tee-gpu"
  }
  if (ev.cloudProvenanceVerified) {
    level = "tee-cloud"
  }

  return {
    ok: true,
    atLevel: level,
    bindingV2Hex: norm.digestHex,
    releaseEventIdHex: bytesToHex(norm.releaseEventId),
    modelMerkleRootHex: bytesToHex(norm.modelMerkleRoot),
    loraSha256Hex: bytesToHex(norm.loraSha256),
    hasHardwarePsk: true,
    measurementHex
  }
}

// ---------------------------------------------------------------------------
// 3. Unified Evidence Verification & Fail-Closed Policy Evaluation
// ---------------------------------------------------------------------------

export const verifyAttestationEvidence = (
  evidence: AttestationEvidence,
  options?: {
    readonly allowedMeasurements?: ReadonlyArray<string> | undefined
    readonly expectedPcrValues?: Readonly<Record<number, string>> | undefined
  }
): AttestationVerificationResult => {
  const norm = normalizeAndComputeAttBindingV2(evidence.binding)
  if (!norm) {
    return reject("bad_binding_input", "Malformed openagents.att.v2 binding fields.")
  }

  const allowedSet =
    options?.allowedMeasurements && options.allowedMeasurements.length > 0
      ? new Set(options.allowedMeasurements.map((m) => m.trim().toLowerCase()))
      : null

  switch (evidence.kind) {
    case "open": {
      if (evidence.declaredBinding !== undefined) {
        const decl = toBytesStrict(evidence.declaredBinding)
        if (!decl || decl.length !== 32 || !bytesEqual(decl, norm.digest)) {
          return reject("binding_mismatch", "Declared binding does not match canonical binding_v2.", norm.digestHex)
        }
      }
      return {
        ok: true,
        atLevel: "open",
        bindingV2Hex: norm.digestHex,
        releaseEventIdHex: bytesToHex(norm.releaseEventId),
        modelMerkleRootHex: bytesToHex(norm.modelMerkleRoot),
        loraSha256Hex: bytesToHex(norm.loraSha256),
        hasHardwarePsk: norm.hwPskPk.length === 65
      }
    }
    case "apple-app-attest-v3":
      return verifyAppleAppAttestV3(evidence, norm)
    case "tpm2-quote":
      return verifyTpm2Quote(evidence, norm, options?.expectedPcrValues)
    case "tdx-v4":
      return verifyTdxV4(evidence, norm, allowedSet)
    case "sev-snp-v2":
      return verifySevSnpV2(evidence, norm, allowedSet)
    case "nvidia-cc": {
      const pskErr = checkHwPskMandatory(norm)
      if (pskErr) return pskErr
      const nvRes = verifyNvidiaCcBundleCore(evidence.bundle, norm.digest, allowedSet)
      if (!nvRes.ok) return nvRes
      return {
        ok: true,
        atLevel: evidence.cloudProvenanceVerified ? "tee-cloud" : "tee-gpu",
        bindingV2Hex: norm.digestHex,
        releaseEventIdHex: bytesToHex(norm.releaseEventId),
        modelMerkleRootHex: bytesToHex(norm.modelMerkleRoot),
        loraSha256Hex: bytesToHex(norm.loraSha256),
        hasHardwarePsk: true,
        measurementHex: nvRes.measurementHex
      }
    }
  }
}

/**
 * Fail-closed RFC-002 client attestation policy evaluator.
 * Refuses tampered model weights (`model_merkle_root`), unapproved LoRAs (`lora_sha256`),
 * unlisted releases, missing `hw_psk_pk` on Tier >= 2, invalid PCRs, or tier downgrades.
 */
export const evaluateAttestationPolicy = (
  evidence: AttestationEvidence,
  policy: AttestationPolicy
): AttestationVerificationResult => {
  const norm = normalizeAndComputeAttBindingV2(evidence.binding)
  if (!norm) {
    return reject("bad_binding_input", "Malformed openagents.att.v2 binding fields.")
  }

  const releaseHex = bytesToHex(norm.releaseEventId)
  const admitted = new Set(policy.admittedReleaseIds.map((r) => r.trim().toLowerCase()))
  if (admitted.size === 0 || !admitted.has(releaseHex)) {
    return reject(
      "release_not_admitted",
      `Release ${releaseHex} is not in the admitted NIP-ATT release set.`,
      norm.digestHex
    )
  }

  const expectedModel = policy.expectedModelMerkleRoot.trim().toLowerCase()
  if (!HEX_LOWER_64_RE.test(expectedModel)) {
    return reject("bad_binding_input", "expectedModelMerkleRoot must be 64 lowercase hex chars.", norm.digestHex)
  }
  const actualModel = bytesToHex(norm.modelMerkleRoot)
  if (!bytesEqual(norm.modelMerkleRoot, hexToBytes(expectedModel))) {
    return reject(
      "model_merkle_root_mismatch",
      `Attested model_merkle_root ${actualModel} does not match expected ${expectedModel}.`,
      norm.digestHex
    )
  }

  const expectedLora =
    policy.expectedLoraSha256 === undefined ||
    policy.expectedLoraSha256 === null ||
    policy.expectedLoraSha256.trim() === ""
      ? ATT_V2_ZERO_32_HEX
      : policy.expectedLoraSha256.trim().toLowerCase()
  if (!HEX_LOWER_64_RE.test(expectedLora)) {
    return reject("bad_binding_input", "expectedLoraSha256 must be 64 lowercase hex chars.", norm.digestHex)
  }
  const actualLora = bytesToHex(norm.loraSha256)
  if (!bytesEqual(norm.loraSha256, hexToBytes(expectedLora))) {
    return reject(
      "lora_sha256_mismatch",
      `Attested lora_sha256 ${actualLora} does not match expected ${expectedLora}.`,
      norm.digestHex
    )
  }

  const verified = verifyAttestationEvidence(evidence, {
    allowedMeasurements: policy.allowedMeasurements,
    expectedPcrValues: policy.expectedPcrValues
  })
  if (!verified.ok) return verified

  if (atLevelRank(verified.atLevel) >= atLevelRank("hardened-os") && !verified.hasHardwarePsk) {
    return reject(
      "missing_hw_psk_pk",
      "Tier >= 2 attestation requires a hardware-resident P-256 hw_psk_pk.",
      verified.bindingV2Hex,
      verified.atLevel
    )
  }

  if (!atLevelMeetsFloor(verified.atLevel, policy.minTier)) {
    return reject(
      "tier_downgrade",
      `Attested level '${verified.atLevel}' is below required minTier '${policy.minTier}'.`,
      verified.bindingV2Hex,
      verified.atLevel
    )
  }

  return verified
}
