import { getPlatformBridge, resolveRuntimeFetch } from "@openagentsinc/app-contracts";
import { redactSecrets } from "./secretMasking.ts";
import type { CandidateRoute, PairedHostRecord, RouteKind } from "./hostClient.ts";

export const HOST_PINS_STORAGE_KEY = "openagents.host_pins.v1";
export const HOST_PROOF_PREFIX = "psionic-host-proof-v1";
export const HOST_PROOF_MAX_FUTURE_SKEW_SEC = 30;
export const HOST_PROOF_MAX_PAST_SKEW_SEC = 120;

const ED25519_SPKI_PREFIX = new Uint8Array([
  0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00,
]);

// ============================================================================
// Pure-JS FIPS 180-4 SHA-256 & SHA-512 + RFC 8032 Ed25519 Verification
// Deterministic across Hermes (iOS/Android) and Node/Vitest without native crashes.
// ============================================================================

const U64_MASK = (1n << 64n) - 1n;

function generatePrimes(count: number): ReadonlyArray<bigint> {
  const primes: Array<bigint> = [];
  let n = 2;
  while (primes.length < count) {
    let isPrime = true;
    for (let d = 2; d * d <= n; d++) {
      if (n % d === 0) {
        isPrime = false;
        break;
      }
    }
    if (isPrime) primes.push(BigInt(n));
    n++;
  }
  return primes;
}

function intSqrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = 1n << BigInt((n.toString(2).length + 1) >> 1);
  while (true) {
    const next = (x + n / x) >> 1n;
    if (next >= x) return x;
    x = next;
  }
}

function intCbrt(n: bigint): bigint {
  if (n < 2n) return n;
  let x = 1n << BigInt(Math.ceil(n.toString(2).length / 3));
  while (true) {
    const next = (2n * x + n / (x * x)) / 3n;
    if (next >= x) return x;
    x = next;
  }
}

const FIRST_80_PRIMES = generatePrimes(80);
const SHA256_IV = Uint32Array.from(
  FIRST_80_PRIMES.slice(0, 8),
  (p) => Number(intSqrt(p << 64n) & 0xffffffffn),
);
const SHA256_K = Uint32Array.from(
  FIRST_80_PRIMES.slice(0, 64),
  (p) => Number(intCbrt(p << 96n) & 0xffffffffn),
);
const SHA512_IV: ReadonlyArray<bigint> = FIRST_80_PRIMES.slice(0, 8).map(
  (p) => intSqrt(p << 128n) & U64_MASK,
);
const SHA512_K: ReadonlyArray<bigint> = FIRST_80_PRIMES.map(
  (p) => intCbrt(p << 192n) & U64_MASK,
);

function rotr32(x: number, n: number): number {
  return (x >>> n) | (x << (32 - n));
}

function rotr64(x: bigint, n: bigint): bigint {
  return ((x >> n) | (x << (64n - n))) & U64_MASK;
}

export function sha256(message: Uint8Array): Uint8Array {
  const bitLen = BigInt(message.length) * 8n;
  const paddedLen = Math.ceil((message.length + 9) / 64) * 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(message);
  buf[message.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Number((bitLen >> 32n) & 0xffffffffn), false);
  view.setUint32(paddedLen - 4, Number(bitLen & 0xffffffffn), false);

  let h0 = SHA256_IV[0]!;
  let h1 = SHA256_IV[1]!;
  let h2 = SHA256_IV[2]!;
  let h3 = SHA256_IV[3]!;
  let h4 = SHA256_IV[4]!;
  let h5 = SHA256_IV[5]!;
  let h6 = SHA256_IV[6]!;
  let h7 = SHA256_IV[7]!;

  const w = new Uint32Array(64);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr32(w[i - 15]!, 7) ^ rotr32(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr32(w[i - 2]!, 17) ^ rotr32(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i++) {
      const s1 = rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  outView.setUint32(20, h5, false);
  outView.setUint32(24, h6, false);
  outView.setUint32(28, h7, false);
  return out;
}

export function sha512(message: Uint8Array): Uint8Array {
  const bitLen = BigInt(message.length) * 8n;
  const paddedLen = Math.ceil((message.length + 17) / 128) * 128;
  const buf = new Uint8Array(paddedLen);
  buf.set(message);
  buf[message.length] = 0x80;
  for (let i = 0; i < 16; i++) {
    buf[paddedLen - 1 - i] = Number((bitLen >> BigInt(i * 8)) & 0xffn);
  }

  let h0 = SHA512_IV[0]!;
  let h1 = SHA512_IV[1]!;
  let h2 = SHA512_IV[2]!;
  let h3 = SHA512_IV[3]!;
  let h4 = SHA512_IV[4]!;
  let h5 = SHA512_IV[5]!;
  let h6 = SHA512_IV[6]!;
  let h7 = SHA512_IV[7]!;

  const w = new Array<bigint>(80).fill(0n);
  for (let offset = 0; offset < paddedLen; offset += 128) {
    for (let i = 0; i < 16; i++) {
      let word = 0n;
      for (let b = 0; b < 8; b++) {
        word = (word << 8n) | BigInt(buf[offset + i * 8 + b]!);
      }
      w[i] = word;
    }
    for (let i = 16; i < 80; i++) {
      const w15 = w[i - 15]!;
      const w2 = w[i - 2]!;
      const s0 = rotr64(w15, 1n) ^ rotr64(w15, 8n) ^ (w15 >> 7n);
      const s1 = rotr64(w2, 19n) ^ rotr64(w2, 61n) ^ (w2 >> 6n);
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) & U64_MASK;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 80; i++) {
      const s1 = rotr64(e, 14n) ^ rotr64(e, 18n) ^ rotr64(e, 41n);
      const ch = (e & f) ^ ((~e & U64_MASK) & g);
      const temp1 = (h + s1 + ch + SHA512_K[i]! + w[i]!) & U64_MASK;
      const s0 = rotr64(a, 28n) ^ rotr64(a, 34n) ^ rotr64(a, 39n);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + maj) & U64_MASK;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) & U64_MASK;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) & U64_MASK;
    }

    h0 = (h0 + a) & U64_MASK;
    h1 = (h1 + b) & U64_MASK;
    h2 = (h2 + c) & U64_MASK;
    h3 = (h3 + d) & U64_MASK;
    h4 = (h4 + e) & U64_MASK;
    h5 = (h5 + f) & U64_MASK;
    h6 = (h6 + g) & U64_MASK;
    h7 = (h7 + h) & U64_MASK;
  }

  const out = new Uint8Array(64);
  const words = [h0, h1, h2, h3, h4, h5, h6, h7];
  for (let i = 0; i < 8; i++) {
    const word = words[i]!;
    for (let b = 0; b < 8; b++) {
      out[i * 8 + b] = Number((word >> BigInt((7 - b) * 8)) & 0xffn);
    }
  }
  return out;
}

// RFC 8032 Ed25519 curve arithmetic over GF(2^255 - 19)
const ED_P = (1n << 255n) - 19n;
const ED_L = (1n << 252n) + 27742317777372353535851937790883648493n;

function modP(a: bigint): bigint {
  const r = a % ED_P;
  return r >= 0n ? r : r + ED_P;
}

function powMod(base: bigint, exp: bigint, mod: bigint): bigint {
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) result = (result * b) % mod;
    b = (b * b) % mod;
    e >>= 1n;
  }
  return result;
}

function invModP(a: bigint): bigint {
  return powMod(a, ED_P - 2n, ED_P);
}

const ED_D = modP(-121665n * invModP(121666n));
const ED_I = powMod(2n, (ED_P - 1n) / 4n, ED_P);
const ED_BY = modP(4n * invModP(5n));
const ED_BX = 15112221349535400772501151409588531511454012693041857206046113283949847762202n;

interface ExtPoint {
  readonly x: bigint;
  readonly y: bigint;
  readonly z: bigint;
  readonly t: bigint;
}

const ED_IDENTITY: ExtPoint = { x: 0n, y: 1n, z: 1n, t: 0n };
const ED_BASE: ExtPoint = { x: ED_BX, y: ED_BY, z: 1n, t: modP(ED_BX * ED_BY) };

function pointAdd(p1: ExtPoint, p2: ExtPoint): ExtPoint {
  const a = modP((p1.y - p1.x) * (p2.y - p2.x));
  const b = modP((p1.y + p1.x) * (p2.y + p2.x));
  const c = modP(2n * ED_D * p1.t * p2.t);
  const d = modP(2n * p1.z * p2.z);
  const e = modP(b - a);
  const f = modP(d - c);
  const g = modP(d + c);
  const h = modP(b + a);
  return {
    x: modP(e * f),
    y: modP(g * h),
    z: modP(f * g),
    t: modP(e * h),
  };
}

function pointDouble(p: ExtPoint): ExtPoint {
  const a = modP(p.x * p.x);
  const b = modP(p.y * p.y);
  const c = modP(2n * p.z * p.z);
  const h = modP(a + b);
  const e = modP(h - modP((p.x + p.y) * (p.x + p.y)));
  const g = modP(a - b);
  const f = modP(c + g);
  return {
    x: modP(e * f),
    y: modP(g * h),
    z: modP(f * g),
    t: modP(e * h),
  };
}

function scalarMul(point: ExtPoint, scalar: bigint): ExtPoint {
  let acc = ED_IDENTITY;
  let addend = point;
  let k = scalar;
  while (k > 0n) {
    if ((k & 1n) === 1n) acc = pointAdd(acc, addend);
    addend = pointDouble(addend);
    k >>= 1n;
  }
  return acc;
}

function pointsEqual(p1: ExtPoint, p2: ExtPoint): boolean {
  return (
    modP(p1.x * p2.z - p2.x * p1.z) === 0n && modP(p1.y * p2.z - p2.y * p1.z) === 0n
  );
}

function bytesToBigIntLE(bytes: Uint8Array): bigint {
  let out = 0n;
  for (let i = bytes.length - 1; i >= 0; i--) {
    out = (out << 8n) | BigInt(bytes[i]!);
  }
  return out;
}

function decodeEd25519Point(bytes: Uint8Array): ExtPoint | null {
  if (bytes.length !== 32) return null;
  const copy = new Uint8Array(bytes);
  const sign = (copy[31]! >> 7) & 1;
  copy[31] = copy[31]! & 0x7f;
  const y = bytesToBigIntLE(copy);
  if (y >= ED_P) return null;

  const y2 = modP(y * y);
  const u = modP(y2 - 1n);
  const v = modP(ED_D * y2 + 1n);
  const v3 = modP(v * v * v);
  const v7 = modP(v3 * v3 * v);
  let x = modP(u * v3 * powMod(modP(u * v7), (ED_P - 5n) / 8n, ED_P));

  const vx2 = modP(v * x * x);
  if (vx2 !== u) {
    if (vx2 === modP(-u)) {
      x = modP(x * ED_I);
    } else {
      return null;
    }
  }
  if (x === 0n && sign === 1) return null;
  if ((x & 1n) !== BigInt(sign)) {
    x = modP(ED_P - x);
  }
  return { x, y, z: 1n, t: modP(x * y) };
}

/**
 * Pure-JS RFC 8032 Ed25519 signature verifier (synchronous fallback for Hermes & all JS engines).
 */
export function verifyEd25519RawSync(
  signature: Uint8Array,
  message: Uint8Array,
  publicKey: Uint8Array,
): boolean {
  if (signature.length !== 64 || publicKey.length !== 32) return false;
  const pointA = decodeEd25519Point(publicKey);
  if (!pointA) return false;

  const rBytes = signature.subarray(0, 32);
  const pointR = decodeEd25519Point(rBytes);
  if (!pointR) return false;

  const s = bytesToBigIntLE(signature.subarray(32, 64));
  if (s >= ED_L) return false;

  const digestInput = new Uint8Array(64 + message.length);
  digestInput.set(rBytes, 0);
  digestInput.set(publicKey, 32);
  digestInput.set(message, 64);
  const h = bytesToBigIntLE(sha512(digestInput)) % ED_L;

  const lhs = scalarMul(ED_BASE, s);
  const rhs = pointAdd(pointR, scalarMul(pointA, h));
  return pointsEqual(lhs, rhs);
}

// ============================================================================
// Encoding / Decoding & Key Fingerprint Helpers
// ============================================================================

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_DECODE_MAP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i++) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

export function utf8Encode(text: string): Uint8Array {
  if (typeof TextEncoder !== "undefined") {
    return new TextEncoder().encode(text);
  }
  const bytes: Array<number> = [];
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(++i);
      code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return new Uint8Array(bytes);
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(raw: string): Uint8Array | null {
  if (typeof raw !== "string") return null;
  const clean = raw.trim().replace(/^0x/i, "");
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    return null;
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]!;
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1]! : 0;
    const b2 = has2 ? bytes[i + 2]! : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_ALPHABET[(triple >> 18) & 0x3f]!;
    out += BASE64_ALPHABET[(triple >> 12) & 0x3f]!;
    if (has1) out += BASE64_ALPHABET[(triple >> 6) & 0x3f]!;
    if (has2) out += BASE64_ALPHABET[triple & 0x3f]!;
  }
  return out.replace(/\+/g, "-").replace(/\//g, "_");
}

export function decodeBase64OrUrl(raw: string): Uint8Array | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || !/^[A-Za-z0-9+/_-]+=*$/.test(trimmed)) return null;
  const normalized = trimmed.replace(/-/g, "+").replace(/_/g, "/").replace(/=+$/, "");
  const rem = normalized.length % 4;
  if (rem === 1) return null;

  const byteLen = Math.floor((normalized.length * 3) / 4);
  const out = new Uint8Array(byteLen);
  let outIdx = 0;

  for (let i = 0; i < normalized.length; i += 4) {
    const c0 = BASE64_DECODE_MAP[normalized.charCodeAt(i)] ?? -1;
    const c1 = BASE64_DECODE_MAP[normalized.charCodeAt(i + 1)] ?? -1;
    const c2 = i + 2 < normalized.length ? (BASE64_DECODE_MAP[normalized.charCodeAt(i + 2)] ?? -1) : 0;
    const c3 = i + 3 < normalized.length ? (BASE64_DECODE_MAP[normalized.charCodeAt(i + 3)] ?? -1) : 0;
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) return null;

    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outIdx < byteLen) out[outIdx++] = (triple >> 16) & 0xff;
    if (outIdx < byteLen) out[outIdx++] = (triple >> 8) & 0xff;
    if (outIdx < byteLen) out[outIdx++] = triple & 0xff;
  }
  return out;
}

function constantTimeBytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i]! ^ b[i]!;
  }
  return diff === 0;
}

function extractRaw32FromBytes(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length === 32) return bytes;
  if (bytes.length === 44 && constantTimeBytesEqual(bytes.subarray(0, 12), ED25519_SPKI_PREFIX)) {
    return bytes.subarray(12, 44);
  }
  return null;
}

/**
 * Accepts a raw 32-byte or 44-byte SPKI Ed25519 public key encoded as hex, base64url, or base64.
 */
export function decodeEd25519PublicKey(encoded: string): Uint8Array | null {
  if (typeof encoded !== "string") return null;
  const trimmed = encoded.trim();
  if (!trimmed) return null;

  // 64 hex chars = 32-byte raw key; 88 hex chars = 44-byte SPKI key.
  if ((trimmed.length === 64 || trimmed.length === 88) && /^[0-9a-fA-F]+$/.test(trimmed)) {
    const fromHex = hexToBytes(trimmed);
    if (fromHex) {
      const raw = extractRaw32FromBytes(fromHex);
      if (raw && decodeEd25519Point(raw)) return raw;
    }
  }

  const fromB64 = decodeBase64OrUrl(trimmed);
  if (fromB64) {
    const raw = extractRaw32FromBytes(fromB64);
    if (raw && decodeEd25519Point(raw)) return raw;
  }
  return null;
}

export function decodeEd25519Signature(encoded: string): Uint8Array | null {
  if (typeof encoded !== "string") return null;
  const trimmed = encoded.trim();
  if (!trimmed) return null;
  if (trimmed.length === 128 && /^[0-9a-fA-F]+$/.test(trimmed)) {
    const fromHex = hexToBytes(trimmed);
    if (fromHex && fromHex.length === 64) return fromHex;
  }
  const fromB64 = decodeBase64OrUrl(trimmed);
  if (fromB64 && fromB64.length === 64) return fromB64;
  return null;
}

/**
 * Computes a short, deterministic SHA-256 fingerprint for UI display (e.g. `sha256:a1b2:c3d4:e5f6:0718`).
 */
export function computeHostKeyFingerprint(publicKey: string | Uint8Array): string | null {
  if (typeof publicKey !== "string" && !(publicKey instanceof Uint8Array)) return null;
  const raw32 = typeof publicKey === "string" ? decodeEd25519PublicKey(publicKey) : extractRaw32FromBytes(publicKey);
  if (!raw32) return null;
  const digestHex = bytesToHex(sha256(raw32));
  const groups = [
    digestHex.slice(0, 4),
    digestHex.slice(4, 8),
    digestHex.slice(8, 12),
    digestHex.slice(12, 16),
  ];
  return `sha256:${groups.join(":")}`;
}

export function mintHostChallengeNonce(): string {
  const bytes = new Uint8Array(18);
  const cryptoObj = globalThis.crypto;
  if (cryptoObj && typeof cryptoObj.getRandomValues === "function") {
    cryptoObj.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytesToBase64Url(bytes);
}

// ============================================================================
// Secure Storage for Pinned Ed25519 Host Keys (`openagents.host_pins.v1`)
// ============================================================================

export interface SecurePinStorage {
  getItem(key: string): string | undefined;
  setItem(key: string, value: string): void;
  deleteItem(key: string): void;
}

export interface HostPinRecord {
  readonly serverId: string;
  readonly hostPublicKey: string;
  readonly rawPublicKeyHex: string;
  readonly fingerprint: string;
  readonly pinnedAt: string;
  readonly repinnedAt?: string | undefined;
}

interface NativeOABridgeLike {
  getSecureItem(key: string): string | undefined;
  setSecureItem(key: string, value: string): void;
  deleteSecureItem(key: string): void;
}

interface NitroModulesProxyLike {
  getHybridClass?(name: string): unknown;
}

let cachedNativeBridge: NativeOABridgeLike | null | undefined;
let configuredStorage: SecurePinStorage | null = null;
const fallbackMemoryStore = new Map<string, string>();

function getNativeOABridge(): NativeOABridgeLike | null {
  const registered = getPlatformBridge();
  if (registered) {
    return registered;
  }
  if (cachedNativeBridge !== undefined) return cachedNativeBridge;
  try {
    const proxy = (globalThis as { NitroModulesProxy?: NitroModulesProxyLike }).NitroModulesProxy;
    if (!proxy || typeof proxy.getHybridClass !== "function") {
      cachedNativeBridge = null;
      return null;
    }
    const hybrid = proxy.getHybridClass("oabridge.OABridge") as Partial<NativeOABridgeLike> | null;
    if (
      hybrid &&
      typeof hybrid.getSecureItem === "function" &&
      typeof hybrid.setSecureItem === "function" &&
      typeof hybrid.deleteSecureItem === "function"
    ) {
      cachedNativeBridge = hybrid as NativeOABridgeLike;
      return cachedNativeBridge;
    }
  } catch {
    // Running outside native Nitro runtime (e.g. Vitest / Node).
  }
  cachedNativeBridge = null;
  return null;
}

/**
 * Allows the app bootstrap or tests to explicitly bind a `SecurePinStorage`
 * (for example, wrapping `OABridge` Keychain methods). Pass `null` to reset.
 */
export function configureSecurePinStorage(storage: SecurePinStorage | null): void {
  configuredStorage = storage;
}

const defaultSecurePinStorage: SecurePinStorage = {
  getItem(key: string): string | undefined {
    if (configuredStorage) return configuredStorage.getItem(key);
    const bridge = getNativeOABridge();
    if (bridge) {
      try {
        return bridge.getSecureItem(key);
      } catch {
        // Fall through to memory fallback if Keychain call throws.
      }
    }
    return fallbackMemoryStore.get(key);
  },
  setItem(key: string, value: string): void {
    if (configuredStorage) {
      configuredStorage.setItem(key, value);
      return;
    }
    const bridge = getNativeOABridge();
    if (bridge) {
      try {
        bridge.setSecureItem(key, value);
        return;
      } catch {
        // Fall through.
      }
    }
    fallbackMemoryStore.set(key, value);
  },
  deleteItem(key: string): void {
    if (configuredStorage) {
      configuredStorage.deleteItem(key);
      return;
    }
    const bridge = getNativeOABridge();
    if (bridge) {
      try {
        bridge.deleteSecureItem(key);
        return;
      } catch {
        // Fall through.
      }
    }
    fallbackMemoryStore.delete(key);
  },
};

export function createInMemoryPinStorage(): SecurePinStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key),
    setItem: (key, value) => {
      map.set(key, value);
    },
    deleteItem: (key) => {
      map.delete(key);
    },
  };
}

const FORBIDDEN_PIN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function loadHostPins(storage: SecurePinStorage = defaultSecurePinStorage): Record<string, HostPinRecord> {
  try {
    const raw = storage.getItem(HOST_PINS_STORAGE_KEY);
    if (typeof raw !== "string" || raw.trim().length === 0) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const valid: Record<string, HostPinRecord> = {};
    for (const [serverId, entryValue] of Object.entries(parsed as Record<string, unknown>)) {
      const cleanKey = serverId.trim();
      if (!cleanKey || FORBIDDEN_PIN_KEYS.has(cleanKey)) continue;
      if (!entryValue || typeof entryValue !== "object" || Array.isArray(entryValue)) continue;
      const entry = entryValue as Partial<HostPinRecord>;
      if (
        typeof entry.serverId !== "string" ||
        entry.serverId.trim() !== cleanKey ||
        typeof entry.hostPublicKey !== "string" ||
        typeof entry.rawPublicKeyHex !== "string" ||
        typeof entry.fingerprint !== "string" ||
        typeof entry.pinnedAt !== "string"
      ) {
        continue;
      }
      const raw32 = decodeEd25519PublicKey(entry.hostPublicKey);
      if (!raw32) continue;
      const canonicalHex = bytesToHex(raw32);
      if (entry.rawPublicKeyHex.trim().toLowerCase() !== canonicalHex) continue;
      const canonicalFingerprint = computeHostKeyFingerprint(raw32);
      if (!canonicalFingerprint) continue;
      valid[cleanKey] = {
        serverId: cleanKey,
        hostPublicKey: entry.hostPublicKey.trim(),
        rawPublicKeyHex: canonicalHex,
        fingerprint: canonicalFingerprint,
        pinnedAt: entry.pinnedAt,
        ...(typeof entry.repinnedAt === "string" ? { repinnedAt: entry.repinnedAt } : {}),
      };
    }
    return valid;
  } catch {
    return {};
  }
}

function saveHostPins(
  pins: Record<string, HostPinRecord>,
  storage: SecurePinStorage = defaultSecurePinStorage,
): void {
  try {
    storage.setItem(HOST_PINS_STORAGE_KEY, JSON.stringify(pins));
  } catch {
    // Avoid throwing uncaught exceptions on locked Keychain or storage errors.
  }
}

export function getHostPin(
  serverId: string,
  storage: SecurePinStorage = defaultSecurePinStorage,
): HostPinRecord | null {
  if (typeof serverId !== "string") return null;
  const cleanId = serverId.trim();
  if (!cleanId || FORBIDDEN_PIN_KEYS.has(cleanId)) return null;
  const pins = loadHostPins(storage);
  return Object.prototype.hasOwnProperty.call(pins, cleanId) ? pins[cleanId]! : null;
}

/**
 * Pins a host's Ed25519 public key on first trust.
 * Refuses to silently overwrite an existing pin with a different key — callers MUST use
 * `repinHostPublicKey` after explicit owner confirmation to rotate a pinned key.
 */
export function pinHostPublicKey(
  serverId: string,
  publicKey: string,
  storage: SecurePinStorage = defaultSecurePinStorage,
): { readonly ok: true; readonly pin: HostPinRecord } | { readonly ok: false; readonly reason: "invalid_key" | "pin_conflict"; readonly existingPin?: HostPinRecord } {
  const cleanId = typeof serverId === "string" ? serverId.trim() : "";
  const raw32 = decodeEd25519PublicKey(publicKey);
  if (!cleanId || FORBIDDEN_PIN_KEYS.has(cleanId) || !raw32) {
    return { ok: false, reason: "invalid_key" };
  }
  const pins = loadHostPins(storage);
  const existing = pins[cleanId];
  const rawHex = bytesToHex(raw32);
  if (existing) {
    if (existing.rawPublicKeyHex === rawHex) {
      return { ok: true, pin: existing };
    }
    return { ok: false, reason: "pin_conflict", existingPin: existing };
  }
  const fingerprint = computeHostKeyFingerprint(raw32)!;
  const record: HostPinRecord = {
    serverId: cleanId,
    hostPublicKey: bytesToBase64Url(raw32),
    rawPublicKeyHex: rawHex,
    fingerprint,
    pinnedAt: new Date().toISOString(),
  };
  pins[cleanId] = record;
  saveHostPins(pins, storage);
  return { ok: true, pin: record };
}

/**
 * Explicit owner re-trust helper — ONLY callable from an explicit user action
 * (e.g., tapping "Re-trust host key" after verifying the new SHA-256 fingerprint on the Mac).
 */
export function repinHostPublicKey(
  serverId: string,
  newPublicKey: string,
  storage: SecurePinStorage = defaultSecurePinStorage,
): HostPinRecord {
  const cleanId = serverId.trim();
  if (!cleanId) {
    throw new Error("serverId is required to re-pin a host public key.");
  }
  const raw32 = decodeEd25519PublicKey(newPublicKey);
  if (!raw32) {
    throw new Error("Invalid Ed25519 public key.");
  }
  const pins = loadHostPins(storage);
  const nowIso = new Date().toISOString();
  const existing = pins[cleanId];
  const record: HostPinRecord = {
    serverId: cleanId,
    hostPublicKey: bytesToBase64Url(raw32),
    rawPublicKeyHex: bytesToHex(raw32),
    fingerprint: computeHostKeyFingerprint(raw32)!,
    pinnedAt: existing?.pinnedAt ?? nowIso,
    repinnedAt: nowIso,
  };
  pins[cleanId] = record;
  saveHostPins(pins, storage);
  return record;
}

export function removeHostPin(
  serverId: string,
  storage: SecurePinStorage = defaultSecurePinStorage,
): void {
  if (typeof serverId !== "string") return;
  const cleanId = serverId.trim();
  if (!cleanId || FORBIDDEN_PIN_KEYS.has(cleanId)) return;
  const pins = loadHostPins(storage);
  if (Object.prototype.hasOwnProperty.call(pins, cleanId)) {
    delete pins[cleanId];
    saveHostPins(pins, storage);
  }
}

// ============================================================================
// Ed25519HostProof Verification (`verifyEd25519HostProof` &
// `verifyHostIdentityBeforeAuth`)
// ============================================================================

export function buildHostProofMessage(
  serverId: string,
  timestampSec: number,
  challenge: string,
): Uint8Array {
  return utf8Encode(`${HOST_PROOF_PREFIX}:${serverId}:${timestampSec}:${challenge}`);
}

export interface ParsedHostProofHeader {
  readonly timestampSec: number;
  readonly challenge: string;
  readonly signature: Uint8Array;
}

export function parseHostProofHeader(rawHeader: string | null | undefined): ParsedHostProofHeader | null {
  if (typeof rawHeader !== "string") return null;
  const trimmed = rawHeader.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(".");
  if (parts.length !== 3) return null;
  const [tsStr, challenge, sigStr] = parts;
  if (!tsStr || !/^\d+$/.test(tsStr) || !challenge || !/^[\x21-\x7e]+$/.test(challenge) || !sigStr) {
    return null;
  }
  const timestampSec = Number.parseInt(tsStr, 10);
  if (!Number.isSafeInteger(timestampSec) || timestampSec <= 0) return null;
  const signature = decodeEd25519Signature(sigStr);
  if (!signature) return null;
  return { timestampSec, challenge, signature };
}

/**
 * Pure deterministic Ed25519 signature verifier.
 * Uses WebCrypto `crypto.subtle` Ed25519 when available (Node 24 / modern WebCrypto)
 * and seamlessly falls back to pure-JS RFC 8032 Ed25519 (Hermes iOS/Android & any runtime).
 */
export async function verifyEd25519HostProof(params: {
  readonly publicKey: string | Uint8Array;
  readonly message: string | Uint8Array;
  readonly signature: string | Uint8Array;
}): Promise<boolean> {
  if (!params || !params.publicKey || !params.signature || params.message === undefined || params.message === null) {
    return false;
  }
  const pk32 =
    typeof params.publicKey === "string"
      ? decodeEd25519PublicKey(params.publicKey)
      : params.publicKey instanceof Uint8Array
        ? extractRaw32FromBytes(params.publicKey)
        : null;
  if (!pk32) return false;

  const sig64 =
    typeof params.signature === "string"
      ? decodeEd25519Signature(params.signature)
      : params.signature instanceof Uint8Array && params.signature.length === 64
        ? params.signature
        : null;
  if (!sig64) return false;

  // Enforce canonical S < L unconditionally before delegating to WebCrypto or pure-JS.
  const s = bytesToBigIntLE(sig64.subarray(32, 64));
  if (s >= ED_L) return false;

  const msgBytes =
    typeof params.message === "string" ? utf8Encode(params.message) : params.message;

  const subtle = globalThis.crypto?.subtle;
  if (subtle && typeof subtle.importKey === "function" && typeof subtle.verify === "function") {
    try {
      const keyBuf = new Uint8Array(pk32);
      const sigBuf = new Uint8Array(sig64);
      const msgBuf = new Uint8Array(msgBytes);
      const cryptoKey = await subtle.importKey("raw", keyBuf, { name: "Ed25519" }, false, [
        "verify",
      ]);
      return await subtle.verify("Ed25519", cryptoKey, sigBuf, msgBuf);
    } catch {
      // Fall through to pure-JS RFC 8032 verifier (e.g. Hermes or WebCrypto without Ed25519).
    }
  }

  return verifyEd25519RawSync(sig64, msgBytes, pk32);
}

export interface HostIdentityTarget {
  readonly serverId: string;
  readonly routeKind?: RouteKind | undefined;
  readonly pinnedPublicKey?: string | null | undefined;
}

export interface HostChallengeResponse {
  readonly serverId: string;
  readonly challenge: string;
  readonly hostProofHeader?: string | null | undefined;
  readonly hostPublicKey?: string | null | undefined;
  readonly timestampSec?: number | undefined;
  readonly signature?: string | null | undefined;
  readonly nowUnixSec?: number | undefined;
}

export type HostIdentityFailureReason = "key_mismatch" | "invalid_signature" | "missing_proof";

export type HostIdentityVerificationResult =
  | {
      readonly ok: true;
      readonly status: "verified" | "unpinned";
      readonly allowSessionToken: true;
      readonly fingerprint: string | null;
    }
  | {
      readonly ok: false;
      readonly reason: HostIdentityFailureReason;
      readonly allowSessionToken: false;
      readonly detail: string;
      readonly expectedFingerprint: string | null;
      readonly presentedFingerprint: string | null;
    };

/**
 * Ed25519HostProof preflight identity gate executed BEFORE transmitting `Authorization: Bearer <sessionToken>`.
 * Fails CLOSED on mismatched Ed25519 key, invalid/expired signature, or missing proof on pinned/remote hosts.
 * NEVER silently overwrites a pinned key.
 */
export async function verifyHostIdentityBeforeAuth(
  host: HostIdentityTarget,
  challengeResponse: HostChallengeResponse,
  options?: {
    readonly storage?: SecurePinStorage | undefined;
    readonly requireProofWhenUnpinned?: boolean | undefined;
  },
): Promise<HostIdentityVerificationResult> {
  const storage = options?.storage ?? defaultSecurePinStorage;
  const storedPin = getHostPin(host.serverId, storage);
  const pinnedKeyInput = host.pinnedPublicKey?.trim() || storedPin?.hostPublicKey || null;
  const pinnedRaw32 = pinnedKeyInput ? decodeEd25519PublicKey(pinnedKeyInput) : null;
  const expectedFingerprint = pinnedRaw32 ? computeHostKeyFingerprint(pinnedRaw32) : null;

  const presentedKeyInput = challengeResponse.hostPublicKey?.trim() || null;
  const presentedRaw32 = presentedKeyInput ? decodeEd25519PublicKey(presentedKeyInput) : null;
  const presentedFingerprint = presentedRaw32 ? computeHostKeyFingerprint(presentedRaw32) : null;

  // 1. Server ID mismatch always fails closed.
  const expectedServerId = typeof host.serverId === "string" ? host.serverId.trim() : "";
  const presentedServerId =
    typeof challengeResponse.serverId === "string" ? challengeResponse.serverId.trim() : "";
  if (!expectedServerId || presentedServerId !== expectedServerId) {
    return {
      ok: false,
      reason: "key_mismatch",
      allowSessionToken: false,
      detail: `Server ID mismatch (expected ${expectedServerId || "unknown"}, got ${presentedServerId || "none"}).`,
      expectedFingerprint,
      presentedFingerprint,
    };
  }

  // 2. If a pinned key is configured in host or storage, check it strictly and NEVER overwrite.
  if (pinnedKeyInput && !pinnedRaw32) {
    return {
      ok: false,
      reason: "key_mismatch",
      allowSessionToken: false,
      detail: "Pinned Ed25519 host public key is malformed.",
      expectedFingerprint: null,
      presentedFingerprint,
    };
  }

  if (pinnedRaw32) {
    if (presentedKeyInput !== null) {
      if (!presentedRaw32 || !constantTimeBytesEqual(pinnedRaw32, presentedRaw32)) {
        return {
          ok: false,
          reason: "key_mismatch",
          allowSessionToken: false,
          detail: "Host presented a different Ed25519 key than the pinned identity (possible MITM).",
          expectedFingerprint,
          presentedFingerprint,
        };
      }
    }

    const hasRawProof = Boolean(
      (challengeResponse.hostProofHeader && challengeResponse.hostProofHeader.trim().length > 0) ||
        (challengeResponse.signature && challengeResponse.signature.trim().length > 0),
    );
    const parsedProof = extractChallengeProof(challengeResponse);
    if (!parsedProof) {
      return {
        ok: false,
        reason: hasRawProof ? "invalid_signature" : "missing_proof",
        allowSessionToken: false,
        detail: hasRawProof
          ? "Pinned host returned a malformed X-Psionic-Host-Proof header."
          : "Pinned host did not return an X-Psionic-Host-Proof header.",
        expectedFingerprint,
        presentedFingerprint,
      };
    }

    if (parsedProof.challenge !== challengeResponse.challenge) {
      return {
        ok: false,
        reason: "invalid_signature",
        allowSessionToken: false,
        detail: "Host proof challenge nonce does not match the issued preflight challenge.",
        expectedFingerprint,
        presentedFingerprint,
      };
    }

    const nowUnixSec = challengeResponse.nowUnixSec ?? Math.floor(Date.now() / 1000);
    const proofAgeSec = nowUnixSec - parsedProof.timestampSec;
    if (
      proofAgeSec < -HOST_PROOF_MAX_FUTURE_SKEW_SEC ||
      proofAgeSec > HOST_PROOF_MAX_PAST_SKEW_SEC
    ) {
      return {
        ok: false,
        reason: "invalid_signature",
        allowSessionToken: false,
        detail: `Host proof timestamp is outside the allowed clock-skew window (${proofAgeSec}s).`,
        expectedFingerprint,
        presentedFingerprint,
      };
    }

    const msg = buildHostProofMessage(
      challengeResponse.serverId,
      parsedProof.timestampSec,
      challengeResponse.challenge,
    );
    const valid = await verifyEd25519HostProof({
      publicKey: pinnedRaw32,
      message: msg,
      signature: parsedProof.signature,
    });
    if (!valid) {
      return {
        ok: false,
        reason: "invalid_signature",
        allowSessionToken: false,
        detail: "Ed25519 host proof signature failed verification against the pinned key.",
        expectedFingerprint,
        presentedFingerprint,
      };
    }

    return {
      ok: true,
      status: "verified",
      allowSessionToken: true,
      fingerprint: expectedFingerprint,
    };
  }

  // 3. Unpinned host: public/remote routes MUST fail closed (per Coax pmc_verify_host_proof).
  const isRemoteRoute = host.routeKind === "public";
  if (isRemoteRoute || options?.requireProofWhenUnpinned) {
    return {
      ok: false,
      reason: "missing_proof",
      allowSessionToken: false,
      detail: "Public/remote host routes require a pinned Ed25519 identity key.",
      expectedFingerprint: null,
      presentedFingerprint,
    };
  }

  // 4. Local / Tailnet unpinned route: if a proof + presented key were returned, verify them anyway.
  const parsedProof = extractChallengeProof(challengeResponse);
  if (parsedProof && presentedRaw32) {
    if (parsedProof.challenge !== challengeResponse.challenge) {
      return {
        ok: false,
        reason: "invalid_signature",
        allowSessionToken: false,
        detail: "Unpinned host proof challenge nonce mismatch.",
        expectedFingerprint: null,
        presentedFingerprint,
      };
    }
    const nowUnixSec = challengeResponse.nowUnixSec ?? Math.floor(Date.now() / 1000);
    const proofAgeSec = nowUnixSec - parsedProof.timestampSec;
    if (
      proofAgeSec < -HOST_PROOF_MAX_FUTURE_SKEW_SEC ||
      proofAgeSec > HOST_PROOF_MAX_PAST_SKEW_SEC
    ) {
      return {
        ok: false,
        reason: "invalid_signature",
        allowSessionToken: false,
        detail: `Host proof timestamp is outside the allowed clock-skew window (${proofAgeSec}s).`,
        expectedFingerprint: null,
        presentedFingerprint,
      };
    }
    const msg = buildHostProofMessage(
      challengeResponse.serverId,
      parsedProof.timestampSec,
      challengeResponse.challenge,
    );
    const valid = await verifyEd25519HostProof({
      publicKey: presentedRaw32,
      message: msg,
      signature: parsedProof.signature,
    });
    if (!valid) {
      return {
        ok: false,
        reason: "invalid_signature",
        allowSessionToken: false,
        detail: "Host proof signature did not match presented Ed25519 key.",
        expectedFingerprint: null,
        presentedFingerprint,
      };
    }
  }

  return {
    ok: true,
    status: "unpinned",
    allowSessionToken: true,
    fingerprint: presentedFingerprint,
  };
}

function extractChallengeProof(response: HostChallengeResponse): ParsedHostProofHeader | null {
  if (response.hostProofHeader) {
    return parseHostProofHeader(response.hostProofHeader);
  }
  if (
    response.signature &&
    typeof response.timestampSec === "number" &&
    Number.isSafeInteger(response.timestampSec) &&
    response.timestampSec > 0 &&
    typeof response.challenge === "string" &&
    response.challenge.trim().length > 0
  ) {
    const signature = decodeEd25519Signature(response.signature);
    if (!signature) return null;
    return {
      timestampSec: response.timestampSec,
      challenge: response.challenge,
      signature,
    };
  }
  return null;
}

/**
 * Helper that enforces zero-bearer preflight before constructing authenticated request headers.
 * Returns `null` (never exposing `sessionToken`) if host proof verification fails.
 */
export async function buildAuthenticatedHeadersIfVerified(
  host: Pick<PairedHostRecord, "serverId" | "sessionToken"> & {
    readonly routeKind?: RouteKind | undefined;
    readonly pinnedPublicKey?: string | null | undefined;
  },
  challengeResponse: HostChallengeResponse,
  options?: { readonly storage?: SecurePinStorage },
): Promise<
  | { readonly ok: true; readonly headers: Record<string, string>; readonly verification: HostIdentityVerificationResult }
  | { readonly ok: false; readonly headers: null; readonly verification: Extract<HostIdentityVerificationResult, { ok: false }> }
> {
  const verification = await verifyHostIdentityBeforeAuth(host, challengeResponse, options);
  if (!verification.ok) {
    return { ok: false, headers: null, verification };
  }
  return {
    ok: true,
    headers: {
      Accept: "application/json",
      Authorization: `Bearer ${host.sessionToken}`,
    },
    verification,
  };
}

// ============================================================================
// Coax `#authority` Candidate URL Validator (`validateCandidateRouteUrl`)
// Mirrors `pmc_admit_candidate_url` + strict RFC 1918 / Loopback / Tailnet gating.
// ============================================================================

export type CandidateUrlRejectionReason =
  | "empty_url"
  | "url_too_long"
  | "invalid_characters"
  | "embedded_credentials"
  | "unsupported_scheme"
  | "malformed_url"
  | "malformed_host"
  | "invalid_port"
  | "cleartext_public_origin";

export type CandidateUrlValidationResult =
  | {
      readonly ok: true;
      readonly normalizedUrl: string;
      readonly kind: RouteKind;
      readonly tls: boolean;
      readonly host: string;
      readonly port: number;
    }
  | {
      readonly ok: false;
      readonly reason: CandidateUrlRejectionReason;
      readonly detail: string;
      readonly kind?: RouteKind | undefined;
      readonly tls?: boolean | undefined;
    };

function parseStrictIpv4(host: string): readonly [number, number, number, number] | null {
  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets: Array<number> = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const val = Number.parseInt(part, 10);
    if (val < 0 || val > 255) return null;
    octets.push(val);
  }
  return [octets[0]!, octets[1]!, octets[2]!, octets[3]!];
}

function isNumericOrObfuscatedIp(host: string): boolean {
  // Catches malformed dotted decimals (`192.168.1.999`, `10.0.0.1.2`), octal (`0177.0.0.1`),
  // hex (`0x7f000001`), and single-integer IPv4 (`2130706433`).
  if (/^\d+$/.test(host)) return true;
  if (/^0x[0-9a-f]+$/i.test(host)) return true;
  const parts = host.split(".");
  return parts.length >= 2 && parts.every((p) => /^(\d+|0x[0-9a-f]+)$/i.test(p));
}

function isValidDnsHostname(host: string): boolean {
  if (!host || host.length > 253) return false;
  const clean = host.endsWith(".") ? host.slice(0, -1) : host;
  if (!clean) return false;
  const labels = clean.split(".");
  for (const label of labels) {
    if (label.length === 0 || label.length > 63) return false;
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label)) return false;
  }
  return true;
}

function isLoopbackIpv6(bareIpv6: string): boolean {
  const lower = bareIpv6.toLowerCase();
  if (lower === "::1") return true;
  // Expanded canonical loopback `0:0:0:0:0:0:0:1` or `0000:...:0001`
  const parts = lower.split(":");
  if (parts.length === 8 && parts.slice(0, 7).every((p) => /^0{1,4}$/.test(p)) && /^0{0,3}1$/.test(parts[7]!)) {
    return true;
  }
  return false;
}

function classifyStrictHost(rawHost: string): { readonly valid: true; readonly kind: RouteKind; readonly canonicalHost: string } | { readonly valid: false; readonly detail: string } {
  const host = rawHost.toLowerCase();
  if (!host) {
    return { valid: false, detail: "URL is missing a hostname." };
  }

  // Bracketed IPv6 literal
  if (host.startsWith("[") || host.endsWith("]")) {
    if (!host.startsWith("[") || !host.endsWith("]")) {
      return { valid: false, detail: "Malformed IPv6 host brackets." };
    }
    const bare = host.slice(1, -1);
    if (!bare || !/^[0-9a-f:.]+$/i.test(bare) || !bare.includes(":")) {
      return { valid: false, detail: "Malformed IPv6 address." };
    }
    if (isLoopbackIpv6(bare)) {
      return { valid: true, kind: "loopback", canonicalHost: "[::1]" };
    }
    return { valid: true, kind: "public", canonicalHost: `[${bare}]` };
  }

  if (host.includes(":")) {
    return { valid: false, detail: "IPv6 addresses must be enclosed in brackets." };
  }

  // Strict IPv4 check before DNS hostname check
  const ipv4 = parseStrictIpv4(host);
  if (ipv4) {
    const [a, b] = ipv4;
    // Loopback: 127.0.0.0/8 (127.0.0.1, etc.)
    if (a === 127) {
      return { valid: true, kind: "loopback", canonicalHost: host };
    }
    // WireGuard Tailnet CGNAT: 100.64.0.0/10 (100.64.0.0 - 100.127.255.255)
    if (a === 100 && b >= 64 && b <= 127) {
      return { valid: true, kind: "tailscale", canonicalHost: host };
    }
    // RFC 1918 LAN: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
    if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
      return { valid: true, kind: "lan", canonicalHost: host };
    }
    return { valid: true, kind: "public", canonicalHost: host };
  }

  if (isNumericOrObfuscatedIp(host)) {
    return { valid: false, detail: `Malformed or obfuscated IPv4 host '${host}'.` };
  }

  if (!isValidDnsHostname(host)) {
    return { valid: false, detail: `Malformed hostname '${host}'.` };
  }

  const trimmedDot = host.endsWith(".") ? host.slice(0, -1) : host;
  if (trimmedDot === "localhost") {
    return { valid: true, kind: "loopback", canonicalHost: "localhost" };
  }
  if (trimmedDot.endsWith(".ts.net") && trimmedDot.length > ".ts.net".length) {
    return { valid: true, kind: "tailscale", canonicalHost: trimmedDot };
  }
  if (trimmedDot.endsWith(".local") && trimmedDot.length > ".local".length) {
    return { valid: true, kind: "lan", canonicalHost: trimmedDot };
  }
  return { valid: true, kind: "public", canonicalHost: trimmedDot };
}

/**
 * Coax `#authority`-aligned candidate route URL admission gate:
 * - Admits `https://` for any valid non-credential host.
 * - Restricts `http://` strictly to loopback (`127.0.0.1`, `localhost`, `::1`),
 *   RFC 1918 LAN (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `*.local`),
 *   or WireGuard Tailnet (`100.64.0.0/10`, `*.ts.net`).
 * - Rejects `http://` on any public/unverified origin, embedded credentials (`user:pass@host`),
 *   non-http(s) schemes (`file:`, `javascript:`, `ftp:`), control/whitespace/backslash chars,
 *   and malformed IP/host/port.
 */
export function validateCandidateRouteUrl(rawUrl: string): CandidateUrlValidationResult {
  if (typeof rawUrl !== "string") {
    return { ok: false, reason: "empty_url", detail: "Candidate route URL is empty." };
  }
  // Reject ASCII control characters (including leading/trailing \r, \n, \t, \0) before trimming spaces.
  for (let i = 0; i < rawUrl.length; i++) {
    const code = rawUrl.charCodeAt(i);
    if (code < 32 || code >= 127) {
      return {
        ok: false,
        reason: "invalid_characters",
        detail: "Candidate route URL contains disallowed whitespace, control characters, or backslashes.",
      };
    }
  }
  const url = rawUrl.trim();
  if (!url) {
    return { ok: false, reason: "empty_url", detail: "Candidate route URL is empty." };
  }
  if (url.length > 512) {
    return { ok: false, reason: "url_too_long", detail: "Candidate route URL exceeds 512 bytes." };
  }

  // Coax `pmc_admit_candidate_url` ASCII control/whitespace/backslash guard
  for (let i = 0; i < url.length; i++) {
    const code = url.charCodeAt(i);
    if (code <= 32 || code >= 127 || code === 0x5c /* '\' */) {
      return {
        ok: false,
        reason: "invalid_characters",
        detail: "Candidate route URL contains disallowed whitespace, control characters, or backslashes.",
      };
    }
  }

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(url);
  if (!schemeMatch) {
    return { ok: false, reason: "malformed_url", detail: "Candidate route URL is missing a scheme." };
  }
  const scheme = schemeMatch[1]!.toLowerCase();
  if (scheme !== "http" && scheme !== "https") {
    return {
      ok: false,
      reason: "unsupported_scheme",
      detail: `Unsupported URL scheme '${scheme}:' (only http:// and https:// are permitted).`,
    };
  }

  const tls = scheme === "https";
  const prefix = `${scheme}://`;
  if (!url.toLowerCase().startsWith(prefix)) {
    return { ok: false, reason: "malformed_url", detail: "Candidate route URL must use 'scheme://host' syntax." };
  }

  const afterScheme = url.slice(prefix.length);
  if (!afterScheme || afterScheme[0] === "/" || afterScheme[0] === ":" || afterScheme[0] === "?" || afterScheme[0] === "#") {
    return { ok: false, reason: "malformed_host", detail: "Candidate route URL has an empty authority." };
  }

  const authorityEnd = afterScheme.search(/[/?#]/);
  const rawAuthority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);

  if (rawAuthority.includes("@") || url.includes("@")) {
    return {
      ok: false,
      reason: "embedded_credentials",
      detail: "Embedded credentials (user:pass@host) are forbidden in candidate route URLs.",
      tls,
    };
  }

  // Split raw authority into host and optional port strictly BEFORE `new URL` normalizes quirks.
  let rawHost = rawAuthority;
  let rawPort = "";
  if (rawAuthority.startsWith("[")) {
    const closeBracket = rawAuthority.indexOf("]");
    if (closeBracket === -1) {
      return { ok: false, reason: "malformed_host", detail: "Unclosed IPv6 host bracket.", tls };
    }
    rawHost = rawAuthority.slice(0, closeBracket + 1);
    const remainder = rawAuthority.slice(closeBracket + 1);
    if (remainder.length > 0) {
      if (!remainder.startsWith(":")) {
        return { ok: false, reason: "malformed_host", detail: "Unexpected characters after IPv6 host.", tls };
      }
      rawPort = remainder.slice(1);
      if (!rawPort) {
        return { ok: false, reason: "invalid_port", detail: "Port number cannot be empty after ':'.", tls };
      }
    }
  } else {
    const colonIdx = rawAuthority.indexOf(":");
    if (colonIdx !== -1) {
      if (rawAuthority.indexOf(":", colonIdx + 1) !== -1) {
        return {
          ok: false,
          reason: "malformed_host",
          detail: "Multiple ':' characters in host authority (enclose IPv6 addresses in brackets).",
          tls,
        };
      }
      rawHost = rawAuthority.slice(0, colonIdx);
      rawPort = rawAuthority.slice(colonIdx + 1);
      if (!rawPort) {
        return { ok: false, reason: "invalid_port", detail: "Port number cannot be empty after ':'.", tls };
      }
    }
  }

  let port = tls ? 443 : 80;
  if (rawPort.length > 0) {
    if (!/^[1-9]\d{0,4}$/.test(rawPort)) {
      return { ok: false, reason: "invalid_port", detail: `Invalid port '${rawPort}'.`, tls };
    }
    port = Number.parseInt(rawPort, 10);
    if (port < 1 || port > 65535) {
      return { ok: false, reason: "invalid_port", detail: `Port ${port} is out of range (1-65535).`, tls };
    }
  }

  const classified = classifyStrictHost(rawHost);
  if (!classified.valid) {
    return { ok: false, reason: "malformed_host", detail: classified.detail, tls };
  }

  // Cross-verify with WHATWG URL parser as defense in depth.
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, reason: "malformed_url", detail: "URL failed WHATWG URL parsing.", tls };
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return {
      ok: false,
      reason: "embedded_credentials",
      detail: "Embedded credentials are forbidden in candidate route URLs.",
      kind: classified.kind,
      tls,
    };
  }

  // Cleartext HTTP policy gate: strictly restricted to loopback, RFC 1918 LAN, or Tailnet.
  if (!tls && classified.kind === "public") {
    return {
      ok: false,
      reason: "cleartext_public_origin",
      detail: `Cleartext http:// is forbidden for public host '${classified.canonicalHost}'; use https://.`,
      kind: "public",
      tls: false,
    };
  }

  const isDefaultPort = (tls && port === 443) || (!tls && port === 80);
  const normalizedUrl = isDefaultPort
    ? `${scheme}://${classified.canonicalHost}`
    : `${scheme}://${classified.canonicalHost}:${port}`;

  return {
    ok: true,
    normalizedUrl,
    kind: classified.kind,
    tls,
    host: classified.canonicalHost,
    port,
  };
}

// ============================================================================
// Connection Doctor Diagnostics (`runConnectionDoctor`)
// ============================================================================

export type ProofStatus = "verified" | "unpinned" | "mismatch" | "error";

export interface RouteProbeParams {
  readonly url: string;
  readonly kind: RouteKind;
  readonly challenge: string;
  readonly tls: boolean;
}

export interface RouteProbeResponse {
  readonly reachable: boolean;
  readonly rttMs: number | null;
  readonly statusCode?: number | undefined;
  readonly serverId?: string | undefined;
  readonly hostProofHeader?: string | null | undefined;
  readonly hostPublicKey?: string | null | undefined;
  readonly error?: string | undefined;
}

export type RouteProbeFn = (params: RouteProbeParams) => Promise<RouteProbeResponse>;

export interface ConnectionDoctorRouteResult {
  readonly kind: RouteKind;
  readonly url: string;
  readonly reachable: boolean;
  readonly rttMs: number | null;
  readonly tls: boolean;
  readonly proofStatus: ProofStatus;
  readonly policyAllowed: boolean;
  readonly policyReason?: string | undefined;
  readonly detail?: string | undefined;
  readonly expectedFingerprint?: string | null | undefined;
  readonly presentedFingerprint?: string | null | undefined;
}

export interface ConnectionDoctorHostInput {
  readonly serverId: string;
  readonly hostName?: string | undefined;
  readonly activeUrl?: string | undefined;
  readonly candidateUrls: ReadonlyArray<CandidateRoute>;
  readonly pinnedPublicKey?: string | null | undefined;
}

export interface ConnectionDoctorReport {
  readonly serverId: string;
  readonly hostName: string;
  readonly checkedAt: string;
  readonly pinnedFingerprint: string | null;
  readonly hasMismatch: boolean;
  readonly healthyRouteCount: number;
  readonly routes: ReadonlyArray<ConnectionDoctorRouteResult>;
}

function doctorRouteOrder(kind: RouteKind): number {
  switch (kind) {
    case "lan":
      return 0;
    case "tailscale":
      return 1;
    case "loopback":
      return 2;
    case "public":
      return 3;
  }
}

/**
 * Default zero-bearer preflight probe for live hosts using `globalThis.fetch` (or an injected `fetchImpl`).
 * Sends `X-Psionic-Challenge` with NO `Authorization` header so `sessionToken`
 * is never exposed before Ed25519 host proof verification.
 */
export function createDefaultRouteProbeFn(
  timeoutMs = 3500,
  fetchImpl?: typeof globalThis.fetch,
): RouteProbeFn {
  return async ({ url, challenge }) => {
    const fetchFn = resolveRuntimeFetch(fetchImpl);
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out after ${timeoutMs}ms`)), timeoutMs);
      });
      const response = await Promise.race([
        fetchFn(`${url.replace(/\/+$/, "")}/api/health`, {
          method: "GET",
          headers: {
            Accept: "application/json",
            "Cache-Control": "no-store",
            "X-Psionic-Challenge": challenge,
          },
        }),
        timeoutPromise,
      ]);
      const rttMs = Math.max(1, Date.now() - started);
      const headerServerId = response.headers?.get("x-psionic-server-id")?.trim() ?? "";
      const hostProofHeader = response.headers?.get("x-psionic-host-proof")?.trim() ?? null;
      const hostPublicKey = response.headers?.get("x-psionic-host-key")?.trim() ?? null;
      let bodyServerId = "";
      let bodyPublicKey: string | null = null;
      try {
        const text = await response.text();
        if (text.trim().length > 0) {
          const parsed = JSON.parse(text) as { id?: string; hostPublicKey?: string; hostPublicKeySpki?: string };
          if (typeof parsed.id === "string") bodyServerId = parsed.id;
          if (typeof parsed.hostPublicKeySpki === "string") bodyPublicKey = parsed.hostPublicKeySpki;
          else if (typeof parsed.hostPublicKey === "string") bodyPublicKey = parsed.hostPublicKey;
        }
      } catch {
        // Ignore non-JSON body on error responses.
      }
      return {
        reachable: response.status > 0,
        rttMs,
        statusCode: response.status,
        serverId: headerServerId || bodyServerId,
        hostProofHeader,
        hostPublicKey: hostPublicKey ?? bodyPublicKey,
      };
    } catch (err) {
      return {
        reachable: false,
        rttMs: null,
        error: err instanceof Error ? err.message : "Route unreachable",
      };
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  };
}

/**
 * Probes every candidate route (`LAN`, `Tailscale`, `Loopback`, `Public/Relay`):
 * 1. Enforces `validateCandidateRouteUrl` BEFORE any packet leaves the device.
 * 2. Issues a fresh zero-bearer `X-Psionic-Challenge` probe per admitted route.
 * 3. Verifies Ed25519 host identity proof against the stored pin.
 */
export async function runConnectionDoctor(
  host: ConnectionDoctorHostInput,
  probeFn: RouteProbeFn = createDefaultRouteProbeFn(),
  options?: {
    readonly storage?: SecurePinStorage | undefined;
    readonly nowUnixSec?: number | undefined;
  },
): Promise<ConnectionDoctorReport> {
  const storage = options?.storage ?? defaultSecurePinStorage;
  const storedPin = getHostPin(host.serverId, storage);
  const pinnedKeyInput = host.pinnedPublicKey?.trim() || storedPin?.hostPublicKey || null;
  const pinnedFingerprint = pinnedKeyInput ? computeHostKeyFingerprint(pinnedKeyInput) : null;

  const seenUrls = new Set<string>();
  const candidates: Array<CandidateRoute> = [];
  for (const cand of host.candidateUrls) {
    if (!cand || typeof cand.url !== "string") continue;
    const trimmed = cand.url.trim();
    if (!trimmed || seenUrls.has(trimmed)) continue;
    seenUrls.add(trimmed);
    candidates.push(cand);
  }
  if (host.activeUrl && !seenUrls.has(host.activeUrl.trim())) {
    const trimmed = host.activeUrl.trim();
    if (trimmed) {
      seenUrls.add(trimmed);
      const checked = validateCandidateRouteUrl(trimmed);
      candidates.push({
        kind: checked.ok ? checked.kind : (checked.kind ?? "public"),
        url: trimmed,
      });
    }
  }

  const results = await Promise.all(
    candidates.map(async (candidate): Promise<ConnectionDoctorRouteResult> => {
      const validation = validateCandidateRouteUrl(candidate.url);
      if (!validation.ok) {
        return {
          kind: validation.kind ?? candidate.kind,
          url: candidate.url,
          reachable: false,
          rttMs: null,
          tls: Boolean(validation.tls),
          proofStatus: "error",
          policyAllowed: false,
          policyReason: validation.detail,
          detail: validation.detail,
        };
      }

      const challenge = mintHostChallengeNonce();
      let probe: RouteProbeResponse;
      try {
        probe = await probeFn({
          url: validation.normalizedUrl,
          kind: validation.kind,
          challenge,
          tls: validation.tls,
        });
      } catch (err) {
        return {
          kind: validation.kind,
          url: validation.normalizedUrl,
          reachable: false,
          rttMs: null,
          tls: validation.tls,
          proofStatus: "error",
          policyAllowed: true,
          detail: err instanceof Error ? redactSecrets(err.message) : "Probe threw an unexpected error",
        };
      }

      if (!probe.reachable) {
        return {
          kind: validation.kind,
          url: validation.normalizedUrl,
          reachable: false,
          rttMs: probe.rttMs,
          tls: validation.tls,
          proofStatus: "error",
          policyAllowed: true,
          detail: probe.error ? redactSecrets(probe.error) : "Route unreachable",
        };
      }

      const verification = await verifyHostIdentityBeforeAuth(
        {
          serverId: host.serverId,
          routeKind: validation.kind,
          pinnedPublicKey: pinnedKeyInput,
        },
        {
          serverId: probe.serverId ?? "",
          challenge,
          hostProofHeader: probe.hostProofHeader,
          hostPublicKey: probe.hostPublicKey,
          nowUnixSec: options?.nowUnixSec,
        },
        { storage },
      );

      if (verification.ok) {
        return {
          kind: validation.kind,
          url: validation.normalizedUrl,
          reachable: true,
          rttMs: probe.rttMs,
          tls: validation.tls,
          proofStatus: verification.status,
          policyAllowed: true,
          expectedFingerprint: pinnedFingerprint,
          presentedFingerprint: verification.fingerprint,
        };
      }

      const proofStatus: ProofStatus =
        verification.reason === "key_mismatch" || verification.reason === "invalid_signature"
          ? "mismatch"
          : "error";

      return {
        kind: validation.kind,
        url: validation.normalizedUrl,
        reachable: true,
        rttMs: probe.rttMs,
        tls: validation.tls,
        proofStatus,
        policyAllowed: true,
        detail: verification.detail,
        expectedFingerprint: verification.expectedFingerprint,
        presentedFingerprint: verification.presentedFingerprint,
      };
    }),
  );

  const sortedRoutes = [...results].sort((a, b) => {
    const orderDiff = doctorRouteOrder(a.kind) - doctorRouteOrder(b.kind);
    if (orderDiff !== 0) return orderDiff;
    if (a.reachable !== b.reachable) return a.reachable ? -1 : 1;
    return (a.rttMs ?? Number.MAX_SAFE_INTEGER) - (b.rttMs ?? Number.MAX_SAFE_INTEGER);
  });

  const hasMismatch = sortedRoutes.some((r) => r.proofStatus === "mismatch");
  const healthyRouteCount = sortedRoutes.filter(
    (r) => r.policyAllowed && r.reachable && (r.proofStatus === "verified" || r.proofStatus === "unpinned"),
  ).length;

  return {
    serverId: host.serverId,
    hostName: host.hostName ?? host.serverId,
    checkedAt: new Date().toISOString(),
    pinnedFingerprint,
    hasMismatch,
    healthyRouteCount,
    routes: sortedRoutes,
  };
}
