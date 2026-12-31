/**
 * Deterministic Spark send idempotency key builder & in-memory double-send guard.
 *
 * Runtime invariants:
 * - Zero DOM, zero Node-only APIs (`node:crypto` is NOT used; ships a pure-TS
 *   FIPS 180-4 SHA-256 implementation that runs identically on Hermes, Electron,
 *   Node, and browsers).
 * - Produces lowercase RFC-9562 UUIDv8 keys compatible with Breez Spark SDK's
 *   `idempotencyKey` contract.
 * - `SparkSendIdempotencyGuard` prevents accidental double-tap double-sends via
 *   in-flight lock + configurable recent-send deduplication window.
 */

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
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function utf8Encode(input: string): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    let code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i++;
      }
    }
    if (code <= 0x7f) {
      bytes.push(code);
    } else if (code <= 0x7ff) {
      bytes.push(0xc0 | (code >>> 6), 0x80 | (code & 0x3f));
    } else if (code <= 0xffff) {
      bytes.push(
        0xe0 | (code >>> 12),
        0x80 | ((code >>> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (code >>> 18),
        0x80 | ((code >>> 12) & 0x3f),
        0x80 | ((code >>> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return new Uint8Array(bytes);
}

function rotr(value: number, shift: number): number {
  return (value >>> shift) | (value << (32 - shift));
}

/**
 * Pure-TS FIPS 180-4 SHA-256 over UTF-8 input. Returns a 32-byte digest.
 */
export function sha256Bytes(input: string): Uint8Array {
  const msg = utf8Encode(input);
  const bitLen = msg.length * 8;
  // Pad: 0x80, then 0x00 bytes until length ≡ 56 (mod 64), then 8-byte big-endian bit length
  const paddedLen = Math.ceil((msg.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(msg);
  padded[msg.length] = 0x80;

  const highBits = Math.floor(bitLen / 0x1_0000_0000);
  const lowBits = bitLen >>> 0;
  padded[paddedLen - 8] = (highBits >>> 24) & 0xff;
  padded[paddedLen - 7] = (highBits >>> 16) & 0xff;
  padded[paddedLen - 6] = (highBits >>> 8) & 0xff;
  padded[paddedLen - 5] = highBits & 0xff;
  padded[paddedLen - 4] = (lowBits >>> 24) & 0xff;
  padded[paddedLen - 3] = (lowBits >>> 16) & 0xff;
  padded[paddedLen - 2] = (lowBits >>> 8) & 0xff;
  padded[paddedLen - 1] = lowBits & 0xff;

  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const idx = offset + i * 4;
      w[i] =
        ((padded[idx]! << 24) |
          (padded[idx + 1]! << 16) |
          (padded[idx + 2]! << 8) |
          padded[idx + 3]!) >>>
        0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15]!, 7) ^ rotr(w[i - 15]!, 18) ^ (w[i - 15]! >>> 3);
      const s1 = rotr(w[i - 2]!, 17) ^ rotr(w[i - 2]!, 19) ^ (w[i - 2]! >>> 10);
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
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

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
  const words = [h0, h1, h2, h3, h4, h5, h6, h7];
  for (let i = 0; i < 8; i++) {
    const val = words[i]!;
    out[i * 4] = (val >>> 24) & 0xff;
    out[i * 4 + 1] = (val >>> 16) & 0xff;
    out[i * 4 + 2] = (val >>> 8) & 0xff;
    out[i * 4 + 3] = val & 0xff;
  }
  return out;
}

/**
 * Pure-TS FIPS 180-4 SHA-256 hex digest (64 lowercase hex characters).
 */
export function sha256Hex(input: string): string {
  const bytes = sha256Bytes(input);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i]!.toString(16).padStart(2, "0");
  }
  return hex;
}

/**
 * Formats 16 bytes into a canonical lowercase RFC-9562 UUIDv8 string.
 */
export function formatUuidV8(bytes: Uint8Array): string {
  const b = new Uint8Array(16);
  b.set(bytes.subarray(0, 16));
  b[6] = (b[6]! & 0x0f) | 0x80; // version 8
  b[8] = (b[8]! & 0x3f) | 0x80; // RFC 4122/9562 variant
  let hex = "";
  for (let i = 0; i < 16; i++) {
    hex += b[i]!.toString(16).padStart(2, "0");
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

export interface SparkSendKeyParams {
  readonly destination: string;
  readonly amountSats: number;
  readonly clientNonce: string;
  /** Optional wallet/account scope prefix to isolate keys across seeds. */
  readonly scope?: string;
}

/**
 * Builds a deterministic lowercase RFC-9562 UUIDv8 idempotency key from
 * `{ destination, amountSats, clientNonce }` using pure-TS SHA-256 over a
 * length-prefixed canonical payload (immune to delimiter collision attacks).
 */
export function buildSparkSendKey(params: SparkSendKeyParams): string {
  const dest = params.destination.trim();
  const safeSats = Number.isFinite(params.amountSats) && params.amountSats > 0
    ? Math.floor(params.amountSats)
    : 0;
  const nonce = params.clientNonce.trim();
  const scope = params.scope?.trim() ?? "default";

  // Length-prefixed canonical framing prevents field-boundary ambiguity
  const canonical = [
    "openagents.spark.send.v1",
    `${scope.length}:${scope}`,
    `${dest.length}:${dest}`,
    `sats:${safeSats}`,
    `${nonce.length}:${nonce}`,
  ].join("|");

  return formatUuidV8(sha256Bytes(canonical));
}

export type SparkSendGuardRejectReason = "in_flight" | "recent_duplicate";

export type SparkSendAcquireResult =
  | { readonly allowed: true; readonly key: string }
  | {
      readonly allowed: false;
      readonly reason: SparkSendGuardRejectReason;
      readonly key: string;
      readonly retryAfterMs?: number;
    };

export type SparkSendExclusiveResult<T> =
  | { readonly ok: true; readonly key: string; readonly value: T }
  | {
      readonly ok: false;
      readonly key: string;
      readonly reason: SparkSendGuardRejectReason;
      readonly retryAfterMs?: number;
    };

export interface SparkSendIdempotencyGuardOptions {
  /** Deduplication window after a completed send. Defaults to 30,000 ms (30s). */
  readonly dedupeWindowMs?: number;
  /** Max number of recent keys retained in memory. Defaults to 256. */
  readonly maxRecentEntries?: number;
  /** Injectable clock for deterministic testing. Defaults to `Date.now`. */
  readonly now?: () => number;
}

/**
 * In-memory in-flight + recent-send deduplication guard preventing accidental
 * double-tap double-sends across mobile & desktop UIs.
 */
export class SparkSendIdempotencyGuard {
  private readonly inFlight = new Set<string>();
  private readonly recentCompleted = new Map<string, number>();
  private readonly dedupeWindowMs: number;
  private readonly maxRecentEntries: number;
  private readonly now: () => number;

  constructor(options?: SparkSendIdempotencyGuardOptions) {
    this.dedupeWindowMs = Math.max(0, options?.dedupeWindowMs ?? 30_000);
    this.maxRecentEntries = Math.max(1, options?.maxRecentEntries ?? 256);
    this.now = options?.now ?? (() => Date.now());
  }

  private pruneExpired(currentMs: number): void {
    for (const [key, completedAt] of this.recentCompleted) {
      if (currentMs - completedAt >= this.dedupeWindowMs) {
        this.recentCompleted.delete(key);
      }
    }
  }

  acquire(key: string): SparkSendAcquireResult {
    const currentMs = this.now();
    this.pruneExpired(currentMs);

    if (this.inFlight.has(key)) {
      return { allowed: false, reason: "in_flight", key };
    }

    const completedAt = this.recentCompleted.get(key);
    if (completedAt !== undefined) {
      const elapsed = currentMs - completedAt;
      if (elapsed < this.dedupeWindowMs) {
        return {
          allowed: false,
          reason: "recent_duplicate",
          key,
          retryAfterMs: this.dedupeWindowMs - elapsed,
        };
      }
      this.recentCompleted.delete(key);
    }

    this.inFlight.add(key);
    return { allowed: true, key };
  }

  /**
   * Releases an in-flight key.
   * - `"succeeded"`: records completion timestamp so accidental double-taps within
   *   `dedupeWindowMs` are blocked.
   * - `"failed"`: clears in-flight state without blocking immediate retry.
   */
  complete(key: string, outcome: "succeeded" | "failed"): void {
    this.inFlight.delete(key);
    if (outcome === "succeeded") {
      const currentMs = this.now();
      this.pruneExpired(currentMs);
      this.recentCompleted.set(key, currentMs);
      while (this.recentCompleted.size > this.maxRecentEntries) {
        const oldestKey = this.recentCompleted.keys().next().value;
        if (oldestKey === undefined) break;
        this.recentCompleted.delete(oldestKey);
      }
    }
  }

  isInFlight(key: string): boolean {
    return this.inFlight.has(key);
  }

  wasRecentlySent(key: string): boolean {
    const currentMs = this.now();
    this.pruneExpired(currentMs);
    const completedAt = this.recentCompleted.get(key);
    return completedAt !== undefined && currentMs - completedAt < this.dedupeWindowMs;
  }

  /**
   * Executes `fn` exclusively for `key`. If `fn` throws, the key is released as
   * `"failed"` so the caller can safely retry, and the error is rethrown.
   */
  async runExclusive<T>(
    key: string,
    fn: () => Promise<T>,
  ): Promise<SparkSendExclusiveResult<T>> {
    const grant = this.acquire(key);
    if (!grant.allowed) {
      return {
        ok: false,
        key: grant.key,
        reason: grant.reason,
        ...(grant.retryAfterMs !== undefined ? { retryAfterMs: grant.retryAfterMs } : {}),
      };
    }

    try {
      const value = await fn();
      this.complete(key, "succeeded");
      return { ok: true, key, value };
    } catch (err) {
      this.complete(key, "failed");
      throw err;
    }
  }

  clear(): void {
    this.inFlight.clear();
    this.recentCompleted.clear();
  }
}
