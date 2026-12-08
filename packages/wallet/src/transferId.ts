import crypto from "node:crypto"
import type { WalletNetwork } from "./schema.ts"

const RFC4122_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

const IDEMPOTENCY_DOMAIN_PREFIX = "openagents.spark-idempotency.v1:"
const SETTLEMENT_COMMITMENT_PREFIX = "openagents.pylon-settlement.v1:"

/**
 * Normalizes any idempotency key into a canonical lowercase RFC-4122 UUID.
 *
 * Breez Spark SDK uses `idempotencyKey` directly as the on-wire Spark
 * `TransferId`, rejecting non-UUID strings with `"Invalid TransferId format"`
 * (historically hit live in #5185 and #13922).
 *
 * - Valid RFC-4122 UUIDs pass through normalized to lowercase.
 * - Arbitrary deterministic keys (e.g. `<64hex-receipt_digest>-worker`) map
 *   deterministically via `SHA-256("openagents.spark-idempotency.v1:" + raw)`
 *   to canonical lowercase RFC-4122 UUIDv5 format.
 */
export function normalizeSparkTransferId(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length === 0) {
    return crypto.randomUUID().toLowerCase()
  }
  if (RFC4122_UUID_RE.test(trimmed)) {
    return trimmed.toLowerCase()
  }
  const digest = crypto
    .createHash("sha256")
    .update(IDEMPOTENCY_DOMAIN_PREFIX)
    .update(trimmed)
    .digest()
  const bytes = Uint8Array.from(digest.subarray(0, 16))
  // Set version 5 (0101xxxx) and RFC-4122 variant (10xxxxxx)
  bytes[6] = (bytes[6]! & 0x0f) | 0x50
  bytes[8] = (bytes[8]! & 0x3f) | 0x80
  const hex = Buffer.from(bytes).toString("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

/**
 * Domain-separated settlement commitment matching `psionic/lib/peer/settled-feed.coax`
 * (`SF_COMMIT_PREFIX = "openagents.pylon-settlement.v1:"`).
 * Contains zero invoices, preimages, mnemonics, or private keys.
 */
export function computeSettlementCommitment(
  network: WalletNetwork,
  paymentHashOrId: string
): string {
  return crypto
    .createHash("sha256")
    .update(`${SETTLEMENT_COMMITMENT_PREFIX}${network}:${paymentHashOrId}`)
    .digest("hex")
}
