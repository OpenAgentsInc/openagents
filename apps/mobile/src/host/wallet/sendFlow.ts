/**
 * Send Confirmation & Idempotency helpers for Spark Bitcoin payments.
 *
 * Includes:
 * - `FeeReapproval`: refuses silent broadcast if live fee jumped between quote & confirm.
 * - Pre-send safety warnings (`high_fee_ratio`, `large_spend`, `dust`).
 * - Deterministic `SparkSendKey` attempt tracker (advances attempt ONLY past confirmed
 *   failed IDs so retries/restarts never double-pay).
 */

import type { SparkSendQuote } from "../sparkWallet.ts";

export interface SendWarning {
  readonly id: "high_fee_ratio" | "large_spend" | "dust";
  readonly title: string;
  readonly detail: string;
}

export interface FeeReapprovalState {
  readonly previousFeeSats: number;
  readonly newFeeSats: number;
  readonly quote: SparkSendQuote;
}

export function evaluateSendWarnings(params: {
  readonly amountSats: number;
  readonly feeSats: number;
  readonly balanceSats: number;
  readonly destinationKind: string;
}): ReadonlyArray<SendWarning> {
  const warnings: SendWarning[] = [];
  const { amountSats, feeSats, balanceSats, destinationKind } = params;

  if (destinationKind === "bitcoin" && amountSats > 0 && amountSats < 546) {
    warnings.push({
      id: "dust",
      title: "Below on-chain dust limit",
      detail: "On-chain outputs below 546 sats may be rejected by the network.",
    });
  }

  if (amountSats > 0 && (feeSats >= 5_000 || feeSats / amountSats >= 0.1)) {
    const pct = Math.round((feeSats / amountSats) * 100);
    warnings.push({
      id: "high_fee_ratio",
      title: "High network fee",
      detail: `Network fee (${feeSats.toLocaleString("en-US")} sats) is ${pct}% of the payment amount.`,
    });
  }

  if (balanceSats > 0 && amountSats + feeSats >= balanceSats * 0.8 && amountSats >= 10_000) {
    warnings.push({
      id: "large_spend",
      title: "Large portion of balance",
      detail: "This payment spends over 80% of your available balance.",
    });
  }

  return warnings;
}

export function detectFeeIncrease(
  previousQuote: SparkSendQuote,
  freshQuote: SparkSendQuote,
): FeeReapprovalState | null {
  if (!freshQuote.ok) return null;
  if (freshQuote.feeSats > previousQuote.feeSats) {
    return {
      previousFeeSats: previousQuote.feeSats,
      newFeeSats: freshQuote.feeSats,
      quote: freshQuote,
    };
  }
  return null;
}

/**
 * Deterministic RFC 9562 UUIDv8 formatting from 16 derived bytes.
 */
export function formatUuidV8FromBytes(bytes: Uint8Array): string {
  const b = new Uint8Array(16);
  b.set(bytes.subarray(0, 16));
  b[6] = (b[6]! & 0x0f) | 0x80; // version 8
  b[8] = (b[8]! & 0x3f) | 0x80; // RFC 4122/9562 variant
  const hex = Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Pure FNV/SHA-style deterministic 128-bit digest for JS environments where
 * synchronous crypto is unavailable, paired with `deriveKey` override for native SHA-256.
 */
function deterministicMix16(input: string): Uint8Array {
  const out = new Uint8Array(16);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  let h3 = 0x9e3779b9;
  let h4 = 0x85ebca6b;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (c * 31), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ ((c << 3) ^ i), 0x27d4eb2f) >>> 0;
  }
  const words = [h1, h2, h3, h4];
  for (let w = 0; w < 4; w++) {
    const val = words[w]!;
    out[w * 4] = (val >>> 24) & 0xff;
    out[w * 4 + 1] = (val >>> 16) & 0xff;
    out[w * 4 + 2] = (val >>> 8) & 0xff;
    out[w * 4 + 3] = val & 0xff;
  }
  return out;
}

/**
 * Deterministic `SparkSendAttempts` idempotency controller:
 * Advances `attempt` ONLY past keys explicitly present in `failedKeys`.
 * Uncertain/in-flight retries return the exact same UUIDv8 idempotency key.
 */
export function resolveNextSendIdempotencyKey(params: {
  readonly scopeKey: string;
  readonly destinationKey: string;
  readonly failedKeys: ReadonlySet<string>;
  readonly maxAttempts?: number;
  readonly deriveBytes?: (payload: string) => Uint8Array;
}): { readonly attempt: number; readonly idempotencyKey: string } {
  const maxAttempts = params.maxAttempts ?? 64;
  const derive = params.deriveBytes ?? deterministicMix16;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const payload = `openagents-spark-send-v1:${params.scopeKey}:${params.destinationKey}:${attempt}`;
    const key = formatUuidV8FromBytes(derive(payload));
    if (!params.failedKeys.has(key)) {
      return { attempt, idempotencyKey: key };
    }
  }
  const fallbackPayload = `openagents-spark-send-v1:${params.scopeKey}:${params.destinationKey}:${maxAttempts}`;
  return {
    attempt: maxAttempts,
    idempotencyKey: formatUuidV8FromBytes(derive(fallbackPayload)),
  };
}
