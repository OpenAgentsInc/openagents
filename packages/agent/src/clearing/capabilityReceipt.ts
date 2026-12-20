/**
 * Stage 6 (`PLG-06`, `#14933`) — Conservation-Checked `openagents.capability.receipt.v1`
 * Emission, Verification & Buyer `openagents.pay.usd-credit.v1` Reconciliation.
 *
 * Enforces two-branch exact integer conservation (`SPEC.md` §2.7):
 *   1. `outcome === "served"`:
 *      - `price_msat >= 1`
 *      - `price_msat === author_msat + dep_msat + platform_msat` (`ConservationViolationError` on any
 *        +/- 1 msat discrepancy or negative leg)
 *      - `buyer_refund_msat === 0`, `debit_usd_micros === hold_usd_micros`, `refund_usd_micros === 0`
 *   2. `outcome === "refunded" | "failed_before_answer"`:
 *      - `price_msat >= 1` (records quoted/held price)
 *      - `author_msat === 0 && dep_msat === 0 && platform_msat === 0` (`dep_author_pubkey === ""`)
 *      - `buyer_refund_msat === price_msat`, `refund_usd_micros === hold_usd_micros`, `debit_usd_micros === 0`
 *   3. Total conservation across all outcomes:
 *      `price_msat === buyer_refund_msat + author_msat + dep_msat + platform_msat`.
 *
 * Zero `FORBIDDEN_BUNDLE_STRINGS`, zero plain `Error` subclasses, zero raw I/O.
 */
import crypto from "node:crypto"
import { signSchnorr, verifySchnorr } from "@openagentsinc/shared/nip-schnorr.ts"
import {
  CAPABILITY_RECEIPT_V1_SCHEMA,
  ConservationViolationError,
  PLUGIN_MAX_BPS,
  PLUGIN_MAX_MSAT,
  PluginWireValidationError,
  USD_CREDIT_V1_SCHEMA,
  computeBuyerRefundMsat,
  decodeCapabilityReceiptV1Jcs,
  encodeCapabilityReceiptV1Jcs,
  encodeUsdCreditV1Jcs,
  isNonZeroLowerHex64,
  isSafeNonNegativeInt,
  isSafePositiveInt,
  selectPrimaryDependencyAuthorPubkey,
  sha256HexJcs,
  validateCapabilityReceiptV1,
  validatePluginDependencies,
  validateUsdCreditV1,
  type CapabilityReceiptOutcome,
  type CapabilityReceiptV1,
  type PluginDependencyRef,
  type UsdCreditV1,
  type UsdCreditV1WorkKind
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

export class CapabilityReceiptError extends Schema.TaggedError<CapabilityReceiptError>()(
  "CapabilityReceiptError",
  {
    code: Schema.Literals([
      "invalid_bps_configuration",
      "invalid_signer_key",
      "signature_verification_failed",
      "digest_mismatch",
      "insufficient_buyer_credits",
      "zero_usd_hold_for_paid_call",
      "local_mode_spend_forbidden"
    ]),
    message: Schema.String
  }
) {}

export interface ComputedCapabilitySplit {
  readonly priceMsat: number
  readonly authorMsat: number
  readonly depMsat: number
  readonly platformMsat: number
  readonly buyerRefundMsat: number
  readonly depAuthorPubkey: string
}

export interface EmitCapabilityReceiptInput {
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly paymentHash: string
  readonly priceMsat: number
  readonly depShareBps?: number | undefined
  readonly platformShareBps?: number | undefined
  readonly dependencies?: ReadonlyArray<PluginDependencyRef> | undefined
  readonly outcome: CapabilityReceiptOutcome
  readonly settledAt: number
  readonly utcDay?: number | undefined
  readonly receiptId?: string | undefined
  readonly requestDigest?: string | undefined
  readonly isInternalTest?: boolean | undefined
  readonly signerPrivateKeyHex?: string | undefined
}

export interface ExplicitCapabilityReceiptInput {
  readonly receiptId?: string | undefined
  readonly requestDigest?: string | undefined
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly depAuthorPubkey?: string | undefined
  readonly dependencies?: ReadonlyArray<PluginDependencyRef> | undefined
  readonly paymentHash: string
  readonly priceMsat: number
  readonly authorMsat: number
  readonly depMsat: number
  readonly platformMsat: number
  readonly outcome: CapabilityReceiptOutcome
  readonly settledAt: number
  readonly utcDay?: number | undefined
  readonly isInternalTest?: boolean | undefined
  readonly signerPrivateKeyHex?: string | undefined
}

export interface EmittedCapabilityReceiptEnvelope {
  readonly receipt: CapabilityReceiptV1
  readonly jcs: string
  readonly receiptDigest: string
  readonly buyerRefundMsat: number
  readonly signerPubkey: string | null
  readonly signatureSchnorrHex: string | null
}

export interface BuyerUsdCreditHoldState {
  readonly mode: "local" | "pro"
  readonly workKind?: UsdCreditV1WorkKind | undefined
  readonly priorBalanceUsdMicros: number
  readonly holdUsdMicros: number
  readonly monthlyCapUsdMicros: number
  readonly priorSpentMonthUsdMicros: number
}

export interface ReconciledBuyerCreditOutcome {
  readonly usdCredit: UsdCreditV1
  readonly usdCreditJcs: string
  readonly buyerRefundMsat: number
  readonly debitedUsdMicros: number
  readonly refundedUsdMicros: number
  readonly nextSpentMonthUsdMicros: number
}

const SECONDS_PER_UTC_DAY = 86_400

/**
 * Computes positive integer UTC day index (`>= 1`) from a positive Unix timestamp in seconds.
 */
export function computeUtcDayFromUnixSeconds(settledAtSeconds: number): number {
  if (!isSafePositiveInt(settledAtSeconds)) {
    throw new PluginWireValidationError({
      schemaId: CAPABILITY_RECEIPT_V1_SCHEMA,
      reason: "invalid_settled_at",
      message: "settled_at must be a positive integer Unix timestamp in seconds."
    })
  }
  return Math.max(1, Math.floor(settledAtSeconds / SECONDS_PER_UTC_DAY))
}

/**
 * Mints a canonical `pr_<32-hex>` receipt ID deterministically from `(releaseDigest, paymentHash, requestDigest)`
 * when `requestDigest` is provided, or from CSPRNG entropy otherwise.
 */
export function mintCapabilityReceiptId(seed?: {
  readonly releaseDigest: string
  readonly paymentHash: string
  readonly requestDigest: string
  readonly outcome?: CapabilityReceiptOutcome | undefined
}): string {
  if (seed) {
    const digest = sha256HexJcs({
      domain: "openagents.capability.receipt-id.v1",
      releaseDigest: seed.releaseDigest.toLowerCase(),
      paymentHash: seed.paymentHash.toLowerCase(),
      requestDigest: seed.requestDigest.toLowerCase(),
      ...(seed.outcome && seed.outcome !== "served" ? { outcome: seed.outcome } : {})
    })
    return `pr_${digest.slice(0, 32)}`
  }
  return `pr_${crypto.randomBytes(16).toString("hex")}`
}

/**
 * Computes exact integer millisatoshi legs using `BigInt` intermediate arithmetic so values up to
 * `PLUGIN_MAX_MSAT` (`210_000_000_000_000`) never suffer IEEE-754 precision loss.
 */
export function computeCapabilityLegSplit(input: {
  readonly priceMsat: number
  readonly depShareBps?: number | undefined
  readonly platformShareBps?: number | undefined
  readonly dependencies?: ReadonlyArray<PluginDependencyRef> | undefined
  readonly outcome: CapabilityReceiptOutcome
}): ComputedCapabilitySplit {
  if (!isSafePositiveInt(input.priceMsat, PLUGIN_MAX_MSAT)) {
    throw new ConservationViolationError({
      reason: "invalid_price_msat",
      priceMsat: input.priceMsat,
      computedMsat: 0,
      message: `price_msat (${String(input.priceMsat)}) must be an integer in 1..${PLUGIN_MAX_MSAT}.`
    })
  }

  const depShareBps = input.depShareBps ?? 0
  const platformShareBps = input.platformShareBps ?? 0
  if (
    !isSafeNonNegativeInt(depShareBps, PLUGIN_MAX_BPS) ||
    !isSafeNonNegativeInt(platformShareBps, PLUGIN_MAX_BPS) ||
    depShareBps + platformShareBps > PLUGIN_MAX_BPS
  ) {
    throw new CapabilityReceiptError({
      code: "invalid_bps_configuration",
      message: `depShareBps (${depShareBps}) and platformShareBps (${platformShareBps}) must be integers in 0..10000 with sum <= 10000.`
    })
  }

  const dependencies = validatePluginDependencies(input.dependencies ?? [])

  if (input.outcome !== "served") {
    return {
      priceMsat: input.priceMsat,
      authorMsat: 0,
      depMsat: 0,
      platformMsat: 0,
      buyerRefundMsat: input.priceMsat,
      depAuthorPubkey: ""
    }
  }

  const priceBig = BigInt(input.priceMsat)
  const platformMsat = Number((priceBig * BigInt(platformShareBps)) / 10_000n)
  const rawDepMsat =
    dependencies.length > 0 ? Number((priceBig * BigInt(depShareBps)) / 10_000n) : 0
  const authorMsat = input.priceMsat - rawDepMsat - platformMsat

  if (authorMsat < 0 || authorMsat + rawDepMsat + platformMsat !== input.priceMsat) {
    throw new ConservationViolationError({
      reason: "served_split_mismatch",
      priceMsat: input.priceMsat,
      computedMsat: authorMsat + rawDepMsat + platformMsat,
      message: "Computed capability split failed exact integer conservation."
    })
  }

  const depAuthorPubkey = selectPrimaryDependencyAuthorPubkey(dependencies, rawDepMsat)
  return {
    priceMsat: input.priceMsat,
    authorMsat,
    depMsat: rawDepMsat,
    platformMsat,
    buyerRefundMsat: 0,
    depAuthorPubkey
  }
}

function finalizeReceiptEnvelope(
  candidate: CapabilityReceiptV1,
  signerPrivateKeyHex?: string | undefined
): EmittedCapabilityReceiptEnvelope {
  const validated = validateCapabilityReceiptV1(candidate)
  const jcs = encodeCapabilityReceiptV1Jcs(validated)
  const receiptDigest = sha256HexJcs(validated)
  const buyerRefundMsat = computeBuyerRefundMsat(validated)

  // Double-check total two-branch conservation invariant across buyer + seller legs
  const totalConserved =
    buyerRefundMsat + validated.author_msat + validated.dep_msat + validated.platform_msat
  if (totalConserved !== validated.price_msat) {
    throw new ConservationViolationError({
      reason: "two_branch_conservation_mismatch",
      priceMsat: validated.price_msat,
      computedMsat: totalConserved,
      message: `Total msat conservation failed: ${totalConserved} !== ${validated.price_msat}.`
    })
  }

  if (signerPrivateKeyHex !== undefined) {
    const cleanPriv = signerPrivateKeyHex.trim().toLowerCase()
    if (!isNonZeroLowerHex64(cleanPriv)) {
      throw new CapabilityReceiptError({
        code: "invalid_signer_key",
        message: "signerPrivateKeyHex must be a non-zero 64-hex secp256k1 private key."
      })
    }
    let sigHex: string
    let derivedPub: string
    try {
      sigHex = signSchnorr(receiptDigest, cleanPriv)
      // Verify signature immediately against author_pubkey if matching, or derive via nip-schnorr
      derivedPub = deriveSchnorrPubkeySafe(cleanPriv, sigHex, receiptDigest)
    } catch (err) {
      throw new CapabilityReceiptError({
        code: "invalid_signer_key",
        message: err instanceof Error ? err.message : String(err)
      })
    }
    return {
      receipt: validated,
      jcs,
      receiptDigest,
      buyerRefundMsat,
      signerPubkey: derivedPub,
      signatureSchnorrHex: sigHex
    }
  }

  return {
    receipt: validated,
    jcs,
    receiptDigest,
    buyerRefundMsat,
    signerPubkey: null,
    signatureSchnorrHex: null
  }
}

function deriveSchnorrPubkeySafe(
  privateKeyHex: string,
  sigHex: string,
  digestHex: string
): string {
  const ecdh = crypto.createECDH("secp256k1")
  ecdh.setPrivateKey(Buffer.from(privateKeyHex, "hex"))
  const uncompressed = ecdh.getPublicKey()
  // Uncompressed secp256k1 point is 65 bytes: 0x04 || x (32 bytes) || y (32 bytes)
  const xOnlyHex = Buffer.from(uncompressed.subarray(1, 33)).toString("hex")
  if (!verifySchnorr(sigHex, digestHex, xOnlyHex)) {
    throw new CapabilityReceiptError({
      code: "signature_verification_failed",
      message: "Self-verification of BIP-340 Schnorr receipt signature failed."
    })
  }
  return xOnlyHex
}

/**
 * Emits a canonical RFC 8785 JCS `openagents.capability.receipt.v1` envelope from plugin
 * bps pricing and `dependencies[]`, enforcing two-branch conservation and deterministic
 * `dep_author_pubkey` selection.
 */
export function emitCapabilityReceipt(
  input: EmitCapabilityReceiptInput
): EmittedCapabilityReceiptEnvelope {
  const split = computeCapabilityLegSplit({
    priceMsat: input.priceMsat,
    depShareBps: input.depShareBps,
    platformShareBps: input.platformShareBps,
    dependencies: input.dependencies,
    outcome: input.outcome
  })

  const receiptId =
    input.receiptId ??
    (input.requestDigest
      ? mintCapabilityReceiptId({
          releaseDigest: input.releaseDigest,
          paymentHash: input.paymentHash,
          requestDigest: input.requestDigest,
          outcome: input.outcome
        })
      : mintCapabilityReceiptId())

  const utcDay = input.utcDay ?? computeUtcDayFromUnixSeconds(input.settledAt)

  const candidate: CapabilityReceiptV1 = {
    author_msat: split.authorMsat,
    author_pubkey: input.authorPubkey.trim().toLowerCase(),
    dep_author_pubkey: split.depAuthorPubkey,
    dep_msat: split.depMsat,
    is_internal_test: input.isInternalTest ?? false,
    outcome: input.outcome,
    payment_hash: input.paymentHash.trim().toLowerCase(),
    platform_msat: split.platformMsat,
    price_msat: split.priceMsat,
    receipt_id: receiptId,
    release_digest: input.releaseDigest.trim().toLowerCase(),
    schema: CAPABILITY_RECEIPT_V1_SCHEMA,
    settled_at: input.settledAt,
    utc_day: utcDay
  }

  return finalizeReceiptEnvelope(candidate, input.signerPrivateKeyHex)
}

/**
 * Builds and conservation-checks a `CapabilityReceiptV1` from explicit integer legs, throwing
 * `ConservationViolationError` on any +/- 1 msat discrepancy, negative leg, or non-zero seller
 * leg on an unserved (`"refunded" | "failed_before_answer"`) receipt.
 */
export function buildCapabilityReceiptFromExplicitLegs(
  input: ExplicitCapabilityReceiptInput
): EmittedCapabilityReceiptEnvelope {
  const dependencies = validatePluginDependencies(input.dependencies ?? [])
  const resolvedDepPubkey =
    input.depAuthorPubkey !== undefined
      ? input.depAuthorPubkey
      : input.outcome === "served"
        ? selectPrimaryDependencyAuthorPubkey(dependencies, input.depMsat)
        : ""

  const receiptId =
    input.receiptId ??
    (input.requestDigest
      ? mintCapabilityReceiptId({
          releaseDigest: input.releaseDigest,
          paymentHash: input.paymentHash,
          requestDigest: input.requestDigest,
          outcome: input.outcome
        })
      : mintCapabilityReceiptId())

  const utcDay = input.utcDay ?? computeUtcDayFromUnixSeconds(input.settledAt)

  const candidate: CapabilityReceiptV1 = {
    author_msat: input.authorMsat,
    author_pubkey: input.authorPubkey.trim().toLowerCase(),
    dep_author_pubkey: resolvedDepPubkey,
    dep_msat: input.depMsat,
    is_internal_test: input.isInternalTest ?? false,
    outcome: input.outcome,
    payment_hash: input.paymentHash.trim().toLowerCase(),
    platform_msat: input.platformMsat,
    price_msat: input.priceMsat,
    receipt_id: receiptId,
    release_digest: input.releaseDigest.trim().toLowerCase(),
    schema: CAPABILITY_RECEIPT_V1_SCHEMA,
    settled_at: input.settledAt,
    utc_day: utcDay
  }

  return finalizeReceiptEnvelope(candidate, input.signerPrivateKeyHex)
}

/**
 * Verifies a serialized RFC 8785 JCS string or decoded `CapabilityReceiptV1` object, optionally
 * enforcing canonical JCS byte-equality, expected `receiptDigest`, and BIP-340 Schnorr signature.
 */
export function verifyCapabilityReceiptJcs(
  rawJsonOrReceipt: string | unknown,
  options?: {
    readonly requireCanonicalJcs?: boolean | undefined
    readonly expectedReceiptDigest?: string | undefined
    readonly signatureSchnorrHex?: string | null | undefined
    readonly expectedSignerPubkey?: string | null | undefined
  }
): EmittedCapabilityReceiptEnvelope {
  let receipt: CapabilityReceiptV1
  if (typeof rawJsonOrReceipt === "string") {
    let parsed: unknown
    try {
      parsed = JSON.parse(rawJsonOrReceipt)
    } catch (err) {
      throw new PluginWireValidationError({
        schemaId: CAPABILITY_RECEIPT_V1_SCHEMA,
        reason: "invalid_json",
        message: err instanceof Error ? err.message : String(err)
      })
    }
    receipt = decodeCapabilityReceiptV1Jcs(JSON.stringify(parsed))
    const canonical = encodeCapabilityReceiptV1Jcs(receipt)
    if (options?.requireCanonicalJcs === true && rawJsonOrReceipt !== canonical) {
      throw new PluginWireValidationError({
        schemaId: CAPABILITY_RECEIPT_V1_SCHEMA,
        reason: "non_canonical_jcs",
        message: "Receipt JSON does not match canonical key-sorted RFC 8785 JCS."
      })
    }
  } else {
    receipt = validateCapabilityReceiptV1(rawJsonOrReceipt)
  }

  const jcs = encodeCapabilityReceiptV1Jcs(receipt)
  const receiptDigest = sha256HexJcs(receipt)

  if (
    options?.expectedReceiptDigest !== undefined &&
    options.expectedReceiptDigest.trim().toLowerCase() !== receiptDigest
  ) {
    throw new CapabilityReceiptError({
      code: "digest_mismatch",
      message: `Receipt digest mismatch: expected ${options.expectedReceiptDigest}, got ${receiptDigest}.`
    })
  }

  let verifiedSigner: string | null = null
  const sig = options?.signatureSchnorrHex ?? null
  if (sig !== null) {
    const signer = (options?.expectedSignerPubkey ?? receipt.author_pubkey).trim().toLowerCase()
    if (!verifySchnorr(sig, receiptDigest, signer)) {
      throw new CapabilityReceiptError({
        code: "signature_verification_failed",
        message: `BIP-340 Schnorr signature verification failed for receipt ${receipt.receipt_id}.`
      })
    }
    verifiedSigner = signer
  } else if (options?.expectedSignerPubkey) {
    throw new CapabilityReceiptError({
      code: "signature_verification_failed",
      message: `Expected signed receipt from ${options.expectedSignerPubkey}, but signatureSchnorrHex was missing.`
    })
  }

  return {
    receipt,
    jcs,
    receiptDigest,
    buyerRefundMsat: computeBuyerRefundMsat(receipt),
    signerPubkey: verifiedSigner,
    signatureSchnorrHex: sig
  }
}

/**
 * Reconciles buyer-facing `openagents.pay.usd-credit.v1` state against a verified
 * `CapabilityReceiptV1`:
 *   - `"served"` -> `debit_usd_micros = holdUsdMicros`, `refund_usd_micros = 0`
 *   - `"refunded" | "failed_before_answer"` -> `refund_usd_micros = holdUsdMicros`,
 *     `debit_usd_micros = 0`, `buyer_refund_msat = price_msat`, full balance restored!
 */
export function reconcileBuyerUsdCreditForReceipt(
  receipt: CapabilityReceiptV1,
  holdState: BuyerUsdCreditHoldState
): ReconciledBuyerCreditOutcome {
  const validatedReceipt = validateCapabilityReceiptV1(receipt)
  if (
    holdState.mode === "local" &&
    (holdState.holdUsdMicros > 0 || validatedReceipt.outcome === "served")
  ) {
    throw new CapabilityReceiptError({
      code: "local_mode_spend_forbidden",
      message: 'mode === "local" forbids nonzero USD holds or paid served receipts (Local Zero-Spend Law).'
    })
  }
  if (
    !isSafeNonNegativeInt(holdState.priorBalanceUsdMicros) ||
    !isSafeNonNegativeInt(holdState.holdUsdMicros) ||
    !isSafeNonNegativeInt(holdState.monthlyCapUsdMicros) ||
    !isSafeNonNegativeInt(holdState.priorSpentMonthUsdMicros)
  ) {
    throw new PluginWireValidationError({
      schemaId: USD_CREDIT_V1_SCHEMA,
      reason: "invalid_hold_state",
      message: "Buyer USD credit hold state fields must be non-negative integers."
    })
  }
  if (holdState.mode === "pro" && validatedReceipt.price_msat > 0 && !isSafePositiveInt(holdState.holdUsdMicros)) {
    throw new CapabilityReceiptError({
      code: "zero_usd_hold_for_paid_call",
      message: `Paid capability receipt (${validatedReceipt.price_msat} msat) requires holdUsdMicros >= 1.`
    })
  }
  if (holdState.priorBalanceUsdMicros < holdState.holdUsdMicros) {
    throw new CapabilityReceiptError({
      code: "insufficient_buyer_credits",
      message: `Buyer balance (${holdState.priorBalanceUsdMicros} usd_micros) is below held amount (${holdState.holdUsdMicros} usd_micros).`
    })
  }

  const isServed = validatedReceipt.outcome === "served"
  const holdUsdMicros = holdState.holdUsdMicros === 0 ? 0 : holdState.holdUsdMicros
  const debitedUsdMicros = isServed ? holdUsdMicros : 0
  const refundedUsdMicros = isServed ? 0 : holdUsdMicros
  const nextBalanceUsdMicros = isServed
    ? holdState.priorBalanceUsdMicros - debitedUsdMicros
    : holdState.priorBalanceUsdMicros
  const priorSpentMonth =
    holdState.priorSpentMonthUsdMicros === 0 ? 0 : holdState.priorSpentMonthUsdMicros
  const nextSpentMonthUsdMicros = isServed
    ? priorSpentMonth + debitedUsdMicros
    : priorSpentMonth

  // `UsdCreditV1.spent_month_usd_micros` is pre-debit monthly spend (`spent_month + debit <= monthly_cap`)
  const usdCredit = validateUsdCreditV1({
    schema: USD_CREDIT_V1_SCHEMA,
    mode: holdState.mode,
    work_kind: holdState.workKind ?? "sandbox",
    balance_usd_micros: nextBalanceUsdMicros === 0 ? 0 : nextBalanceUsdMicros,
    hold_usd_micros: holdUsdMicros,
    debit_usd_micros: debitedUsdMicros,
    refund_usd_micros: refundedUsdMicros,
    monthly_cap_usd_micros:
      holdState.monthlyCapUsdMicros === 0 ? 0 : holdState.monthlyCapUsdMicros,
    spent_month_usd_micros: priorSpentMonth
  })

  return {
    usdCredit,
    usdCreditJcs: encodeUsdCreditV1Jcs(usdCredit),
    buyerRefundMsat: computeBuyerRefundMsat(validatedReceipt),
    debitedUsdMicros,
    refundedUsdMicros,
    nextSpentMonthUsdMicros
  }
}

export const emitCapabilityReceiptEffect = (
  input: EmitCapabilityReceiptInput
): Effect.Effect<
  EmittedCapabilityReceiptEnvelope,
  CapabilityReceiptError | ConservationViolationError | PluginWireValidationError
> =>
  Effect.try({
    try: () => emitCapabilityReceipt(input),
    catch: (err) =>
      err instanceof CapabilityReceiptError ||
      err instanceof ConservationViolationError ||
      err instanceof PluginWireValidationError
        ? err
        : new PluginWireValidationError({
            schemaId: CAPABILITY_RECEIPT_V1_SCHEMA,
            reason: "emit_receipt_failed",
            message: String(err)
          })
  })

export const verifyCapabilityReceiptEffect = (
  rawJsonOrReceipt: string | unknown,
  options?: Parameters<typeof verifyCapabilityReceiptJcs>[1]
): Effect.Effect<
  EmittedCapabilityReceiptEnvelope,
  CapabilityReceiptError | ConservationViolationError | PluginWireValidationError
> =>
  Effect.try({
    try: () => verifyCapabilityReceiptJcs(rawJsonOrReceipt, options),
    catch: (err) =>
      err instanceof CapabilityReceiptError ||
      err instanceof ConservationViolationError ||
      err instanceof PluginWireValidationError
        ? err
        : new PluginWireValidationError({
            schemaId: CAPABILITY_RECEIPT_V1_SCHEMA,
            reason: "verify_receipt_failed",
            message: String(err)
          })
  })
