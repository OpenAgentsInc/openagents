/**
 * Stage 6 (`PLG-06`, `#14933`) — Dual-Rail `NIP-X402` (`x402` / L402 / MPP) Capability
 * Clearing Broker (`CapabilityClearingHandler`).
 *
 * Bridges buyer-facing `openagents.pay.usd-credit.v1` (`usd_micros` holds/debits/refunds) to
 * fixed-price HTTP `402` Lightning/Spark settlement bound cryptographically to
 * `(requestDigest, releaseDigest)` within the session's `PluginGrantRecord` caps, emitting
 * conservation-checked `openagents.capability.receipt.v1` receipts and feeding `AuthorRoyaltySweeper`.
 *
 * Zero `FORBIDDEN_BUNDLE_STRINGS`, zero plain `Error` subclasses, zero `Effect.run*`.
 */
import { hexToBytes, sha256Hex } from "@openagentsinc/shared/sha256.ts"
import {
  ConservationViolationError,
  PLUGIN_MAX_MSAT,
  PluginWireValidationError,
  USD_CREDIT_V1_SCHEMA,
  isLowerHex64,
  isNonZeroLowerHex64,
  isSafePositiveInt,
  isValidPluginId,
  sha256HexJcs,
  validateNipAtifLineageV1,
  validatePluginDependencies,
  validatePluginPricingSpec,
  validateUsdCreditV1,
  type CapabilityClearingHandler,
  type CapabilityReceiptOutcome,
  type CapabilityReceiptV1,
  type NipAtifLineageV1,
  type PluginDependencyRef,
  type PluginPricingSpec,
  type UsdCreditV1,
  type UsdCreditV1WorkKind,
  type X402ChallengeContext,
  type X402SettlementResult
} from "@openagentsinc/shared/plugin-vnext.ts"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import { AuthorRoyaltySweeper, AuthorRoyaltySweeperError } from "./authorRoyaltySweeper.ts"
import {
  CapabilityReceiptError,
  emitCapabilityReceipt,
  reconcileBuyerUsdCreditForReceipt,
  type EmittedCapabilityReceiptEnvelope
} from "./capabilityReceipt.ts"

const DEFAULT_FALLBACK_AUTHOR_PUBKEY = "a1".repeat(32)

export class X402ClearingBrokerError extends Schema.TaggedError<X402ClearingBrokerError>()(
  "X402ClearingBrokerError",
  {
    code: Schema.Literals([
      "invalid_plugin_registration",
      "challenge_binding_mismatch",
      "local_mode_spend_forbidden",
      "grant_budget_exceeded",
      "insufficient_usd_credits",
      "monthly_cap_exceeded",
      "invalid_payment_preimage",
      "rail_driver_failed",
      "unknown_receipt_id",
      "already_refunded"
    ]),
    pluginId: Schema.optionalKey(Schema.String),
    receiptId: Schema.optionalKey(Schema.String),
    message: Schema.String
  }
) {}

export interface ParsedX402ChallengeDetails {
  readonly scheme: "X402" | "L402" | "Payment"
  readonly token: string
  readonly paymentHash: string
  readonly invoice?: string | undefined
  readonly pinnedReleaseDigest?: string | undefined
  readonly pinnedRequestDigest?: string | undefined
  readonly authorPubkey?: string | undefined
}

export interface PluginClearingRegistration {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly pricing: PluginPricingSpec
  readonly dependencies?: ReadonlyArray<PluginDependencyRef> | undefined
}

export interface X402PaymentRailRequest {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly requestDigest: string
  readonly bindingDigest: string
  readonly paymentHash: string
  readonly token: string
  readonly invoice?: string | undefined
  readonly quotedMsat: number
  readonly quotedUsdMicros: number
}

export type X402PaymentRailOutcome =
  | {
      readonly ok: true
      readonly preimageHex: string
      readonly settledAtSeconds?: number | undefined
    }
  | {
      readonly ok: false
      readonly reason: string
      readonly settledAtSeconds?: number | undefined
    }

export interface X402PaymentRailDriver {
  readonly payChallenge: (
    request: X402PaymentRailRequest
  ) => Promise<X402PaymentRailOutcome> | X402PaymentRailOutcome
}

export interface SettledX402CallRecord {
  readonly idempotencyKey: string
  readonly pluginId: string
  readonly releaseDigest: string
  readonly requestDigest: string
  readonly bindingDigest: string
  readonly paymentHash: string
  readonly quotedMsat: number
  readonly quotedUsdMicros: number
  readonly debitedUsdMicros: number
  readonly refundedUsdMicros: number
  readonly receiptEnvelope: EmittedCapabilityReceiptEnvelope
  readonly usdCreditSnapshot: UsdCreditV1
  readonly paymentHeader?: string | undefined
  readonly royaltyAccrued: boolean
  readonly confirmedServed?: boolean | undefined
}

export interface X402SpendEvaluation extends X402SettlementResult {
  readonly deduplicated?: boolean | undefined
}

export interface X402ClearingBrokerOptions {
  readonly mode?: "local" | "pro" | undefined
  readonly workKind?: UsdCreditV1WorkKind | undefined
  readonly initialBalanceUsdMicros?: number | undefined
  readonly monthlyCapUsdMicros?: number | undefined
  readonly initialSpentMonthUsdMicros?: number | undefined
  readonly railDriver?: X402PaymentRailDriver | undefined
  readonly royaltySweeper?: AuthorRoyaltySweeper | undefined
  readonly dependencyGraph?: ReadonlyMap<string, ReadonlyArray<PluginDependencyRef>> | undefined
  readonly nowSeconds?: (() => number) | undefined
  readonly signerPrivateKeyHex?: string | undefined
  /** If true, waits for `confirmCallServed(receiptId)` before feeding `AuthorRoyaltySweeper`. */
  readonly deferRoyaltyAccrualUntilConfirmed?: boolean | undefined
}

function extractHeaderParam(header: string, names: ReadonlyArray<string>): string | undefined {
  for (const name of names) {
    const quotedRe = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`, "i")
    const qMatch = quotedRe.exec(header)
    if (qMatch && qMatch[1] !== undefined) {
      return qMatch[1].trim()
    }
    const bareRe = new RegExp(`\\b${name}\\s*=\\s*([^,\\s]+)`, "i")
    const bMatch = bareRe.exec(header)
    if (bMatch && bMatch[1] !== undefined) {
      return bMatch[1].trim()
    }
  }
  return undefined
}

export function normalizeRequestDigestHex(rawDigest: string): string {
  const clean = rawDigest.trim().toLowerCase()
  if (isNonZeroLowerHex64(clean)) return clean
  return sha256HexJcs({ domain: "openagents.nip-x402.request-digest.v1", raw: rawDigest })
}

export function computeX402ContextBindingDigest(input: {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly requestDigest: string
  readonly paymentHash: string
  readonly quotedMsat: number
  readonly quotedUsdMicros: number
}): string {
  return sha256HexJcs({
    domain: "openagents.nip-x402.bind.v1",
    paymentHash: input.paymentHash.toLowerCase(),
    pluginId: input.pluginId.toLowerCase(),
    quotedMsat: input.quotedMsat,
    quotedUsdMicros: input.quotedUsdMicros,
    releaseDigest: input.releaseDigest.toLowerCase(),
    requestDigest: normalizeRequestDigestHex(input.requestDigest)
  })
}

export function parseX402ChallengeHeader(
  challengeHeader: string,
  fallbackSeed: {
    readonly pluginId: string
    readonly releaseDigest: string
    readonly requestDigest: string
  }
): ParsedX402ChallengeDetails {
  const trimmed = challengeHeader.trim()
  const lower = trimmed.toLowerCase()
  const scheme: ParsedX402ChallengeDetails["scheme"] = lower.startsWith("l402")
    ? "L402"
    : lower.startsWith("payment")
      ? "Payment"
      : "X402"

  const token =
    extractHeaderParam(trimmed, ["token", "macaroon", "id"]) ??
    sha256HexJcs({
      domain: "openagents.nip-x402.token.v1",
      pluginId: fallbackSeed.pluginId,
      releaseDigest: fallbackSeed.releaseDigest,
      requestDigest: fallbackSeed.requestDigest
    }).slice(0, 32)

  const rawPaymentHash = extractHeaderParam(trimmed, ["payment_hash", "paymentHash", "hash"])
  const paymentHash =
    rawPaymentHash && isNonZeroLowerHex64(rawPaymentHash.toLowerCase())
      ? rawPaymentHash.toLowerCase()
      : sha256Hex(
          hexToBytes(
            sha256HexJcs({
              domain: "openagents.nip-x402.deterministic-preimage.v1",
              token,
              releaseDigest: fallbackSeed.releaseDigest.toLowerCase(),
              requestDigest: normalizeRequestDigestHex(fallbackSeed.requestDigest)
            })
          )
        )

  const invoice = extractHeaderParam(trimmed, ["invoice", "bolt11"])
  const pinnedReleaseDigest = extractHeaderParam(trimmed, ["release_digest", "releaseDigest"])
  const pinnedRequestDigest = extractHeaderParam(trimmed, ["request_digest", "requestDigest"])
  const authorPubkey = extractHeaderParam(trimmed, ["author_pubkey", "authorPubkey"])

  return {
    scheme,
    token,
    paymentHash,
    ...(invoice ? { invoice } : {}),
    ...(pinnedReleaseDigest ? { pinnedReleaseDigest: pinnedReleaseDigest.toLowerCase() } : {}),
    ...(pinnedRequestDigest ? { pinnedRequestDigest: pinnedRequestDigest.toLowerCase() } : {}),
    ...(authorPubkey ? { authorPubkey: authorPubkey.toLowerCase() } : {})
  }
}

/**
 * Deterministic in-memory / regtest `X402PaymentRailDriver` that stores or derives genuine
 * 32-byte preimages whose `SHA-256` equals `paymentHash`.
 */
export function makeDeterministicX402RailDriver(options?: {
  readonly preimagesByPaymentHash?: ReadonlyMap<string, string> | undefined
  readonly nowSeconds?: (() => number) | undefined
}): {
  readonly driver: X402PaymentRailDriver
  readonly issueChallengeForPreimage: (
    preimageHex: string,
    extra?: {
      readonly token?: string | undefined
      readonly releaseDigest?: string | undefined
      readonly requestDigest?: string | undefined
      readonly quotedMsat?: number | undefined
      readonly quotedUsdMicros?: number | undefined
    }
  ) => { readonly paymentHash: string; readonly challengeHeader: string }
} {
  const knownPreimages = new Map<string, string>(options?.preimagesByPaymentHash ?? [])

  return {
    issueChallengeForPreimage(preimageHex, extra) {
      const cleanPre = preimageHex.trim().toLowerCase()
      if (!isNonZeroLowerHex64(cleanPre)) {
        throw new X402ClearingBrokerError({
          code: "invalid_payment_preimage",
          message: "Challenge preimageHex must be a non-zero 64-hex string."
        })
      }
      const paymentHash = sha256Hex(hexToBytes(cleanPre))
      knownPreimages.set(paymentHash, cleanPre)
      const parts = [
        `token="${extra?.token ?? `tok_${paymentHash.slice(0, 16)}`}"`,
        `payment_hash="${paymentHash}"`
      ]
      if (extra?.releaseDigest) parts.push(`release_digest="${extra.releaseDigest}"`)
      if (extra?.requestDigest) parts.push(`request_digest="${extra.requestDigest}"`)
      if (extra?.quotedMsat !== undefined) parts.push(`msat="${extra.quotedMsat}"`)
      if (extra?.quotedUsdMicros !== undefined) parts.push(`usd_micros="${extra.quotedUsdMicros}"`)
      return {
        paymentHash,
        challengeHeader: `X402 ${parts.join(", ")}`
      }
    },
    driver: {
      payChallenge(req) {
        const nowSec = options?.nowSeconds ? options.nowSeconds() : 1_795_200_005
        const registered = knownPreimages.get(req.paymentHash)
        if (registered) {
          return { ok: true, preimageHex: registered, settledAtSeconds: nowSec }
        }
        // Derive deterministic preimage matching `parseX402ChallengeHeader` fallback seed
        const derivedPreimage = sha256HexJcs({
          domain: "openagents.nip-x402.deterministic-preimage.v1",
          token: req.token,
          releaseDigest: req.releaseDigest.toLowerCase(),
          requestDigest: normalizeRequestDigestHex(req.requestDigest)
        })
        if (sha256Hex(hexToBytes(derivedPreimage)) === req.paymentHash) {
          return { ok: true, preimageHex: derivedPreimage, settledAtSeconds: nowSec }
        }
        return {
          ok: false,
          reason: `Unknown payment_hash ${req.paymentHash} in deterministic rail driver.`,
          settledAtSeconds: nowSec
        }
      }
    }
  }
}

export class X402ClearingBroker implements CapabilityClearingHandler {
  private readonly mode: "local" | "pro"
  private readonly workKind: UsdCreditV1WorkKind
  private balanceUsdMicros: number
  private inFlightHoldUsdMicros = 0
  private readonly monthlyCapUsdMicros: number
  private spentMonthUsdMicros: number
  private readonly railDriver: X402PaymentRailDriver
  readonly royaltySweeper: AuthorRoyaltySweeper
  private readonly dependencyGraph = new Map<string, ReadonlyArray<PluginDependencyRef>>()
  private readonly atifLineagesById = new Map<string, NipAtifLineageV1>()
  private readonly nowSeconds: () => number
  private readonly signerPrivateKeyHex: string | undefined
  private readonly deferRoyaltyAccrual: boolean

  private readonly registrations = new Map<string, PluginClearingRegistration>()
  private readonly inFlightByIdempotencyKey = new Map<string, Promise<X402SettlementResult>>()
  private readonly settledByIdempotencyKey = new Map<string, SettledX402CallRecord>()
  private readonly recordsByReceiptId = new Map<string, SettledX402CallRecord>()

  constructor(options: X402ClearingBrokerOptions = {}) {
    this.mode = options.mode ?? "pro"
    this.workKind = options.workKind ?? "sandbox"
    this.balanceUsdMicros = options.initialBalanceUsdMicros ?? 10_000_000 // default $10.00 in memory
    this.monthlyCapUsdMicros = options.monthlyCapUsdMicros ?? 0
    this.spentMonthUsdMicros = options.initialSpentMonthUsdMicros ?? 0
    this.railDriver = options.railDriver ?? makeDeterministicX402RailDriver().driver
    this.royaltySweeper = options.royaltySweeper ?? new AuthorRoyaltySweeper()
    if (options.dependencyGraph) {
      for (const [k, deps] of options.dependencyGraph.entries()) {
        this.dependencyGraph.set(k.trim().toLowerCase(), deps)
      }
    }
    this.nowSeconds = options.nowSeconds ?? (() => Math.max(1, Math.floor(Date.now() / 1_000)))
    this.signerPrivateKeyHex = options.signerPrivateKeyHex
    this.deferRoyaltyAccrual = options.deferRoyaltyAccrualUntilConfirmed ?? false
  }

  private mergeStaticAndAtifDependencies(
    staticDeps: ReadonlyArray<PluginDependencyRef>,
    existingGraphDeps: ReadonlyArray<PluginDependencyRef>,
    cleanPluginId: string
  ): ReadonlyArray<PluginDependencyRef> {
    const merged: Array<PluginDependencyRef> = [...staticDeps]
    let totalBps = merged.reduce((sum, dep) => sum + dep.weightBps, 0)
    for (const candidate of existingGraphDeps) {
      if (!candidate.pluginId.startsWith("atif/")) continue
      const alreadyPresent = merged.some(
        (d) =>
          d.pluginId === candidate.pluginId ||
          (d.pluginId.startsWith("atif/") &&
            d.releaseDigest === candidate.releaseDigest &&
            d.authorPubkey === candidate.authorPubkey)
      )
      if (alreadyPresent) continue
      if (
        totalBps + candidate.weightBps <= PLUGIN_MAX_MSAT &&
        totalBps + candidate.weightBps <= 10_000
      ) {
        merged.push(candidate)
        totalBps += candidate.weightBps
      }
    }
    return validatePluginDependencies(merged, cleanPluginId)
  }

  registerPlugin(registration: PluginClearingRegistration): void {
    const cleanId = registration.pluginId.trim().toLowerCase()
    const cleanDigest = registration.releaseDigest.trim().toLowerCase()
    const cleanAuthor = registration.authorPubkey.trim().toLowerCase()
    if (
      !isValidPluginId(cleanId) ||
      !isNonZeroLowerHex64(cleanDigest) ||
      !isNonZeroLowerHex64(cleanAuthor)
    ) {
      throw new X402ClearingBrokerError({
        code: "invalid_plugin_registration",
        pluginId: registration.pluginId,
        message:
          "PluginClearingRegistration requires valid pluginId, 64-hex releaseDigest, and 64-hex authorPubkey."
      })
    }
    validatePluginPricingSpec(registration.pricing, "openagents.clearing.registration.v1")
    const staticDeps = validatePluginDependencies(registration.dependencies ?? [], cleanId)
    const existingGraphDeps =
      this.dependencyGraph.get(`${cleanId}@${cleanDigest}`) ??
      this.dependencyGraph.get(cleanId) ??
      []
    const deps = this.mergeStaticAndAtifDependencies(staticDeps, existingGraphDeps, cleanId)
    this.registrations.set(`${cleanId}@${cleanDigest}`, {
      pluginId: cleanId,
      releaseDigest: cleanDigest,
      authorPubkey: cleanAuthor,
      pricing: registration.pricing,
      dependencies: deps
    })
    this.registrations.set(cleanId, {
      pluginId: cleanId,
      releaseDigest: cleanDigest,
      authorPubkey: cleanAuthor,
      pricing: registration.pricing,
      dependencies: deps
    })
    if (deps.length > 0) {
      this.dependencyGraph.set(`${cleanId}@${cleanDigest}`, deps)
      this.dependencyGraph.set(cleanId, deps)
    } else {
      this.dependencyGraph.delete(`${cleanId}@${cleanDigest}`)
      this.dependencyGraph.delete(cleanId)
    }
  }

  registerAtifLineage(lineage: NipAtifLineageV1, weightBps = 5_000): NipAtifLineageV1 {
    const validated = validateNipAtifLineageV1(lineage)
    this.atifLineagesById.set(validated.eventId, validated)
    if (validated.distilledPluginId && validated.distilledReleaseDigest) {
      const cleanPlugin = validated.distilledPluginId.toLowerCase()
      const cleanDigest = validated.distilledReleaseDigest.toLowerCase()
      const safeTrajSlug =
        validated.trajectoryId
          .toLowerCase()
          .replace(/[^a-z0-9-]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 48) || "trace"
      const atifDep: PluginDependencyRef = {
        pluginId: `atif/${safeTrajSlug}`,
        releaseDigest: validated.artifactDigest.toLowerCase(),
        authorPubkey: validated.contributorPubkey.toLowerCase(),
        weightBps: Math.max(1, Math.min(10_000, Math.trunc(weightBps)))
      }
      const existing =
        this.dependencyGraph.get(`${cleanPlugin}@${cleanDigest}`) ??
        this.registrations.get(`${cleanPlugin}@${cleanDigest}`)?.dependencies ??
        this.dependencyGraph.get(cleanPlugin) ??
        this.registrations.get(cleanPlugin)?.dependencies ??
        []
      const alreadyPresent = existing.some(
        (d) =>
          d.pluginId === atifDep.pluginId ||
          (d.pluginId.startsWith("atif/") &&
            d.releaseDigest === atifDep.releaseDigest &&
            d.authorPubkey === atifDep.authorPubkey)
      )
      if (!alreadyPresent) {
        const currentTotal = existing.reduce((s, d) => s + d.weightBps, 0)
        if (currentTotal + atifDep.weightBps <= 10_000) {
          const merged = validatePluginDependencies([...existing, atifDep], cleanPlugin)
          this.dependencyGraph.set(`${cleanPlugin}@${cleanDigest}`, merged)
          this.dependencyGraph.set(cleanPlugin, merged)
          const pinnedReg = this.registrations.get(`${cleanPlugin}@${cleanDigest}`)
          if (pinnedReg) {
            this.registrations.set(`${cleanPlugin}@${cleanDigest}`, {
              ...pinnedReg,
              dependencies: merged
            })
          }
          const bareReg = this.registrations.get(cleanPlugin)
          if (bareReg && bareReg.releaseDigest === cleanDigest) {
            this.registrations.set(cleanPlugin, {
              ...bareReg,
              dependencies: merged
            })
          }
        }
      }
    }
    return validated
  }

  listAtifLineages(): ReadonlyArray<NipAtifLineageV1> {
    return [...this.atifLineagesById.values()]
  }

  getUsdCreditState(): UsdCreditV1 {
    return validateUsdCreditV1({
      schema: USD_CREDIT_V1_SCHEMA,
      mode: this.mode,
      work_kind: this.workKind,
      balance_usd_micros: this.balanceUsdMicros,
      hold_usd_micros: this.inFlightHoldUsdMicros,
      debit_usd_micros: 0,
      refund_usd_micros: 0,
      monthly_cap_usd_micros: this.monthlyCapUsdMicros,
      spent_month_usd_micros: this.spentMonthUsdMicros
    })
  }

  creditBuyerBalanceUsdMicros(deltaUsdMicros: number): UsdCreditV1 {
    if (isSafePositiveInt(deltaUsdMicros)) {
      this.balanceUsdMicros += deltaUsdMicros
    }
    return this.getUsdCreditState()
  }

  getRecordByReceiptId(receiptId: string): SettledX402CallRecord | undefined {
    return this.recordsByReceiptId.get(receiptId.trim())
  }

  listRecords(): ReadonlyArray<SettledX402CallRecord> {
    return [...this.recordsByReceiptId.values()]
  }

  /**
   * `CapabilityClearingHandler.settleX402Challenge` implementation.
   * Atomically validates `Grant` caps, `(requestDigest, releaseDigest)` binding, buyer `usd_micros`
   * balance, and Lightning/Spark preimage SHA-256 conservation.
   */
  async settleX402Challenge(ctx: X402ChallengeContext): Promise<X402SpendEvaluation> {
    const cleanPluginId = ctx.pluginId.trim().toLowerCase()
    const cleanReleaseDigest = ctx.releaseDigest.trim().toLowerCase()
    const normalizedReqDigest = normalizeRequestDigestHex(ctx.requestDigest)

    if (this.mode === "local") {
      return {
        approved: false,
        debitedUsdMicros: 0,
        reason: "local_mode_spend_forbidden: mode === 'local' enforces zero USD/X402 spend."
      }
    }

    if (
      !isValidPluginId(cleanPluginId) ||
      !isNonZeroLowerHex64(cleanReleaseDigest) ||
      !isSafePositiveInt(ctx.quotedMsat, PLUGIN_MAX_MSAT) ||
      !isSafePositiveInt(ctx.quotedUsdMicros)
    ) {
      return {
        approved: false,
        debitedUsdMicros: 0,
        reason: "invalid_x402_challenge_context"
      }
    }

    if (
      ctx.maxCallMsat <= 0 ||
      ctx.maxTurnUsdMicros <= 0 ||
      ctx.quotedMsat > ctx.maxCallMsat ||
      ctx.quotedUsdMicros > ctx.maxTurnUsdMicros
    ) {
      return {
        approved: false,
        debitedUsdMicros: 0,
        reason: `grant_budget_exceeded: quoted (${ctx.quotedMsat} msat / ${ctx.quotedUsdMicros} usd_micros) exceeds grant (${ctx.maxCallMsat} msat / ${ctx.maxTurnUsdMicros} usd_micros).`
      }
    }

    const parsed = parseX402ChallengeHeader(ctx.challengeHeader, {
      pluginId: cleanPluginId,
      releaseDigest: cleanReleaseDigest,
      requestDigest: normalizedReqDigest
    })

    // Cryptographic context binding check: reject cross-plugin or cross-request replay!
    if (
      parsed.pinnedReleaseDigest !== undefined &&
      parsed.pinnedReleaseDigest !== cleanReleaseDigest
    ) {
      return {
        approved: false,
        debitedUsdMicros: 0,
        reason: `challenge_binding_mismatch: challenge release_digest (${parsed.pinnedReleaseDigest}) !== granted releaseDigest (${cleanReleaseDigest}).`
      }
    }
    if (
      parsed.pinnedRequestDigest !== undefined &&
      parsed.pinnedRequestDigest !== normalizedReqDigest &&
      parsed.pinnedRequestDigest !== ctx.requestDigest.trim().toLowerCase()
    ) {
      return {
        approved: false,
        debitedUsdMicros: 0,
        reason:
          "challenge_binding_mismatch: challenge request_digest does not match outbound requestDigest."
      }
    }

    const idempotencyKey = `${cleanPluginId}:${cleanReleaseDigest}:${normalizedReqDigest}:${parsed.paymentHash}`
    const existing = this.settledByIdempotencyKey.get(idempotencyKey)
    if (existing) {
      if (existing.receiptEnvelope.receipt.outcome === "served") {
        return {
          approved: true,
          paymentHeader: existing.paymentHeader,
          receiptId: existing.receiptEnvelope.receipt.receipt_id,
          debitedUsdMicros: 0,
          deduplicated: true
        }
      }
      return {
        approved: false,
        receiptId: existing.receiptEnvelope.receipt.receipt_id,
        debitedUsdMicros: 0,
        reason: `already_refunded: challenge receipt ${existing.receiptEnvelope.receipt.receipt_id} is in state ${existing.receiptEnvelope.receipt.outcome}.`
      }
    }

    const existingInFlight = this.inFlightByIdempotencyKey.get(idempotencyKey)
    if (existingInFlight) {
      const primary = await existingInFlight
      return primary.approved ? { ...primary, debitedUsdMicros: 0, deduplicated: true } : primary
    }

    const settlementTask = this.executeSingleX402Settlement({
      ctx,
      cleanPluginId,
      cleanReleaseDigest,
      normalizedReqDigest,
      parsed,
      idempotencyKey
    })
    this.inFlightByIdempotencyKey.set(idempotencyKey, settlementTask)
    try {
      return await settlementTask
    } finally {
      this.inFlightByIdempotencyKey.delete(idempotencyKey)
    }
  }

  private resolveSettledAtSeconds(candidate?: number | undefined): number {
    if (candidate !== undefined && isSafePositiveInt(candidate)) {
      return candidate
    }
    const fallback = this.nowSeconds()
    return isSafePositiveInt(fallback) ? fallback : Math.max(1, Math.floor(Date.now() / 1_000))
  }

  private async executeSingleX402Settlement(input: {
    readonly ctx: X402ChallengeContext
    readonly cleanPluginId: string
    readonly cleanReleaseDigest: string
    readonly normalizedReqDigest: string
    readonly parsed: ParsedX402ChallengeDetails
    readonly idempotencyKey: string
  }): Promise<X402SettlementResult> {
    const { ctx, cleanPluginId, cleanReleaseDigest, normalizedReqDigest, parsed, idempotencyKey } =
      input

    const availableBalance = this.balanceUsdMicros - this.inFlightHoldUsdMicros
    if (availableBalance < ctx.quotedUsdMicros) {
      return {
        approved: false,
        debitedUsdMicros: 0,
        reason: `insufficient_usd_credits: available ${availableBalance} usd_micros < quoted ${ctx.quotedUsdMicros} usd_micros.`
      }
    }
    if (
      this.monthlyCapUsdMicros > 0 &&
      this.spentMonthUsdMicros + this.inFlightHoldUsdMicros + ctx.quotedUsdMicros >
        this.monthlyCapUsdMicros
    ) {
      return {
        approved: false,
        debitedUsdMicros: 0,
        reason: `monthly_cap_exceeded: monthly_cap_usd_micros (${this.monthlyCapUsdMicros}) exceeded.`
      }
    }

    const bindingDigest = computeX402ContextBindingDigest({
      pluginId: cleanPluginId,
      releaseDigest: cleanReleaseDigest,
      requestDigest: normalizedReqDigest,
      paymentHash: parsed.paymentHash,
      quotedMsat: ctx.quotedMsat,
      quotedUsdMicros: ctx.quotedUsdMicros
    })

    const reg =
      this.registrations.get(`${cleanPluginId}@${cleanReleaseDigest}`) ??
      this.registrations.get(cleanPluginId)
    const authorPubkey =
      reg?.authorPubkey ??
      (parsed.authorPubkey && isNonZeroLowerHex64(parsed.authorPubkey)
        ? parsed.authorPubkey
        : DEFAULT_FALLBACK_AUTHOR_PUBKEY)
    const depShareBps = reg?.pricing.depShareBps ?? 0
    const platformShareBps = reg?.pricing.platformShareBps ?? 0
    const graphDeps =
      this.dependencyGraph.get(`${cleanPluginId}@${cleanReleaseDigest}`) ??
      this.dependencyGraph.get(cleanPluginId)
    const dependencies = this.mergeStaticAndAtifDependencies(
      reg?.dependencies ?? [],
      graphDeps ?? [],
      cleanPluginId
    )

    // Atomic pre-flight USD hold
    const priorBalance = this.balanceUsdMicros
    const priorSpentMonth = this.spentMonthUsdMicros
    this.inFlightHoldUsdMicros += ctx.quotedUsdMicros

    let railOutcome: X402PaymentRailOutcome
    try {
      railOutcome = await this.railDriver.payChallenge({
        pluginId: cleanPluginId,
        releaseDigest: cleanReleaseDigest,
        requestDigest: normalizedReqDigest,
        bindingDigest,
        paymentHash: parsed.paymentHash,
        token: parsed.token,
        ...(parsed.invoice !== undefined ? { invoice: parsed.invoice } : {}),
        quotedMsat: ctx.quotedMsat,
        quotedUsdMicros: ctx.quotedUsdMicros
      })
    } catch (err) {
      this.inFlightHoldUsdMicros = Math.max(0, this.inFlightHoldUsdMicros - ctx.quotedUsdMicros)
      const failedRecord = this.recordFailedPreAnswerSettlement({
        idempotencyKey,
        pluginId: cleanPluginId,
        releaseDigest: cleanReleaseDigest,
        requestDigest: normalizedReqDigest,
        bindingDigest,
        paymentHash: parsed.paymentHash,
        authorPubkey,
        dependencies,
        quotedMsat: ctx.quotedMsat,
        quotedUsdMicros: ctx.quotedUsdMicros,
        priorBalance,
        priorSpentMonth,
        settledAt: this.resolveSettledAtSeconds()
      })
      return {
        approved: false,
        receiptId: failedRecord.receiptEnvelope.receipt.receipt_id,
        debitedUsdMicros: 0,
        reason: `rail_driver_failed: ${err instanceof Error ? err.message : String(err)}`
      }
    }

    this.inFlightHoldUsdMicros = Math.max(0, this.inFlightHoldUsdMicros - ctx.quotedUsdMicros)
    const settledAt = this.resolveSettledAtSeconds(railOutcome.settledAtSeconds)

    if (!railOutcome.ok) {
      const failedRecord = this.recordFailedPreAnswerSettlement({
        idempotencyKey,
        pluginId: cleanPluginId,
        releaseDigest: cleanReleaseDigest,
        requestDigest: normalizedReqDigest,
        bindingDigest,
        paymentHash: parsed.paymentHash,
        authorPubkey,
        dependencies,
        quotedMsat: ctx.quotedMsat,
        quotedUsdMicros: ctx.quotedUsdMicros,
        priorBalance,
        priorSpentMonth,
        settledAt
      })
      return {
        approved: false,
        receiptId: failedRecord.receiptEnvelope.receipt.receipt_id,
        debitedUsdMicros: 0,
        reason: railOutcome.reason
      }
    }

    // Verify cryptographic preimage commitment (`SHA-256(preimage) === paymentHash`)!
    const cleanPreimage = railOutcome.preimageHex.trim().toLowerCase()
    const validPreimage =
      isLowerHex64(cleanPreimage) &&
      isNonZeroLowerHex64(cleanPreimage) &&
      sha256Hex(hexToBytes(cleanPreimage)) === parsed.paymentHash

    if (!validPreimage) {
      const failedRecord = this.recordFailedPreAnswerSettlement({
        idempotencyKey,
        pluginId: cleanPluginId,
        releaseDigest: cleanReleaseDigest,
        requestDigest: normalizedReqDigest,
        bindingDigest,
        paymentHash: parsed.paymentHash,
        authorPubkey,
        dependencies,
        quotedMsat: ctx.quotedMsat,
        quotedUsdMicros: ctx.quotedUsdMicros,
        priorBalance,
        priorSpentMonth,
        settledAt
      })
      return {
        approved: false,
        receiptId: failedRecord.receiptEnvelope.receipt.receipt_id,
        debitedUsdMicros: 0,
        reason: "invalid_payment_preimage: sha256(preimage) did not match challenge payment_hash."
      }
    }

    // Commit served receipt & USD debit
    const receiptEnvelope = emitCapabilityReceipt({
      releaseDigest: cleanReleaseDigest,
      authorPubkey,
      paymentHash: parsed.paymentHash,
      priceMsat: ctx.quotedMsat,
      depShareBps,
      platformShareBps,
      dependencies,
      outcome: "served",
      settledAt,
      requestDigest: normalizedReqDigest,
      signerPrivateKeyHex: this.signerPrivateKeyHex
    })

    const creditReconciled = reconcileBuyerUsdCreditForReceipt(receiptEnvelope.receipt, {
      mode: this.mode,
      workKind: this.workKind,
      priorBalanceUsdMicros: this.balanceUsdMicros,
      holdUsdMicros: ctx.quotedUsdMicros,
      monthlyCapUsdMicros: this.monthlyCapUsdMicros,
      priorSpentMonthUsdMicros: this.spentMonthUsdMicros
    })

    this.balanceUsdMicros = creditReconciled.usdCredit.balance_usd_micros
    this.spentMonthUsdMicros = creditReconciled.nextSpentMonthUsdMicros

    let royaltyAccrued = false
    if (!this.deferRoyaltyAccrual) {
      this.royaltySweeper.accrueCapabilityReceipt({
        receipt: receiptEnvelope.receipt,
        rootPluginId: cleanPluginId,
        dependencies,
        dependencyGraph: this.dependencyGraph
      })
      royaltyAccrued = true
    }

    const paymentHeader = `${parsed.scheme} token="${parsed.token}", preimage="${cleanPreimage}", payment_hash="${parsed.paymentHash}", bind="${bindingDigest}"`
    const record: SettledX402CallRecord = {
      idempotencyKey,
      pluginId: cleanPluginId,
      releaseDigest: cleanReleaseDigest,
      requestDigest: normalizedReqDigest,
      bindingDigest,
      paymentHash: parsed.paymentHash,
      quotedMsat: ctx.quotedMsat,
      quotedUsdMicros: ctx.quotedUsdMicros,
      debitedUsdMicros: creditReconciled.debitedUsdMicros,
      refundedUsdMicros: 0,
      receiptEnvelope,
      usdCreditSnapshot: creditReconciled.usdCredit,
      paymentHeader,
      royaltyAccrued
    }

    this.settledByIdempotencyKey.set(idempotencyKey, record)
    this.recordsByReceiptId.set(receiptEnvelope.receipt.receipt_id, record)

    return {
      approved: true,
      paymentHeader,
      receiptId: receiptEnvelope.receipt.receipt_id,
      debitedUsdMicros: creditReconciled.debitedUsdMicros
    }
  }

  /**
   * Confirms answer delivery when `deferRoyaltyAccrualUntilConfirmed === true`, accruing
   * royalties to direct + transitive dependency authors only after verified answer delivery.
   */
  confirmCallServed(receiptId: string): SettledX402CallRecord {
    const existing = this.recordsByReceiptId.get(receiptId.trim())
    if (!existing) {
      throw new X402ClearingBrokerError({
        code: "unknown_receipt_id",
        receiptId,
        message: `Unknown receiptId "${receiptId}".`
      })
    }
    if (existing.receiptEnvelope.receipt.outcome !== "served") {
      return existing
    }
    if (existing.royaltyAccrued) {
      if (existing.confirmedServed) {
        return existing
      }
      const confirmed: SettledX402CallRecord = { ...existing, confirmedServed: true }
      this.recordsByReceiptId.set(receiptId.trim(), confirmed)
      this.settledByIdempotencyKey.set(existing.idempotencyKey, confirmed)
      return confirmed
    }
    const reg =
      this.registrations.get(`${existing.pluginId}@${existing.releaseDigest}`) ??
      this.registrations.get(existing.pluginId)
    const graphDeps =
      this.dependencyGraph.get(`${existing.pluginId}@${existing.releaseDigest}`) ??
      this.dependencyGraph.get(existing.pluginId)
    const dependencies = this.mergeStaticAndAtifDependencies(
      reg?.dependencies ?? [],
      graphDeps ?? [],
      existing.pluginId
    )
    this.royaltySweeper.accrueCapabilityReceipt({
      receipt: existing.receiptEnvelope.receipt,
      rootPluginId: existing.pluginId,
      dependencies,
      dependencyGraph: this.dependencyGraph
    })
    const updated: SettledX402CallRecord = {
      ...existing,
      royaltyAccrued: true,
      confirmedServed: true
    }
    this.recordsByReceiptId.set(receiptId.trim(), updated)
    this.settledByIdempotencyKey.set(existing.idempotencyKey, updated)
    return updated
  }

  /**
   * Buyer-protection refund / `failed_before_answer` reversal:
   * Emits a conservation-checked zero-seller-leg `CapabilityReceiptV1` (`author_msat === 0 &&
   * dep_msat === 0 && platform_msat === 0`), restores the buyer's `usd_micros` balance in full
   * (`refund_usd_micros === hold_usd_micros`, `debit_usd_micros === 0`), and ensures zero royalties accrue.
   */
  refundOrFailCall(
    receiptId: string,
    outcome: Exclude<CapabilityReceiptOutcome, "served"> = "failed_before_answer"
  ): SettledX402CallRecord {
    const existing = this.recordsByReceiptId.get(receiptId.trim())
    if (!existing) {
      throw new X402ClearingBrokerError({
        code: "unknown_receipt_id",
        receiptId,
        message: `Cannot refund unknown receiptId "${receiptId}".`
      })
    }
    if (existing.receiptEnvelope.receipt.outcome !== "served") {
      throw new X402ClearingBrokerError({
        code: "already_refunded",
        receiptId,
        message: `Receipt "${receiptId}" is already in unserved state "${existing.receiptEnvelope.receipt.outcome}".`
      })
    }

    if (existing.royaltyAccrued) {
      this.royaltySweeper.reverseAccruedReceipt(existing.receiptEnvelope.receipt.receipt_id)
    }

    const restoredPriorBalance = this.balanceUsdMicros + existing.debitedUsdMicros
    const restoredPriorSpentMonth = Math.max(
      0,
      this.spentMonthUsdMicros - existing.debitedUsdMicros
    )

    const unservedEnvelope = emitCapabilityReceipt({
      releaseDigest: existing.releaseDigest,
      authorPubkey: existing.receiptEnvelope.receipt.author_pubkey,
      paymentHash: existing.paymentHash,
      priceMsat: existing.quotedMsat,
      outcome,
      settledAt: this.resolveSettledAtSeconds(),
      receiptId: existing.receiptEnvelope.receipt.receipt_id,
      signerPrivateKeyHex: this.signerPrivateKeyHex
    })

    const reconciled = reconcileBuyerUsdCreditForReceipt(unservedEnvelope.receipt, {
      mode: this.mode,
      workKind: this.workKind,
      priorBalanceUsdMicros: restoredPriorBalance,
      holdUsdMicros: existing.quotedUsdMicros,
      monthlyCapUsdMicros: this.monthlyCapUsdMicros,
      priorSpentMonthUsdMicros: restoredPriorSpentMonth
    })

    this.balanceUsdMicros = reconciled.usdCredit.balance_usd_micros
    this.spentMonthUsdMicros = reconciled.nextSpentMonthUsdMicros

    const refundedRecord: SettledX402CallRecord = {
      ...existing,
      debitedUsdMicros: 0,
      refundedUsdMicros: reconciled.refundedUsdMicros,
      receiptEnvelope: unservedEnvelope,
      usdCreditSnapshot: reconciled.usdCredit,
      royaltyAccrued: false,
      confirmedServed: false
    }

    this.recordsByReceiptId.set(unservedEnvelope.receipt.receipt_id, refundedRecord)
    this.settledByIdempotencyKey.set(existing.idempotencyKey, refundedRecord)
    return refundedRecord
  }

  settleX402ChallengeEffect(
    ctx: X402ChallengeContext
  ): Effect.Effect<X402SettlementResult, X402ClearingBrokerError> {
    return Effect.tryPromise({
      try: () => this.settleX402Challenge(ctx),
      catch: (err) =>
        err instanceof X402ClearingBrokerError
          ? err
          : new X402ClearingBrokerError({
              code: "rail_driver_failed",
              pluginId: ctx.pluginId,
              message: err instanceof Error ? err.message : String(err)
            })
    })
  }

  refundOrFailCallEffect(
    receiptId: string,
    outcome: Exclude<CapabilityReceiptOutcome, "served"> = "failed_before_answer"
  ): Effect.Effect<
    SettledX402CallRecord,
    | X402ClearingBrokerError
    | AuthorRoyaltySweeperError
    | CapabilityReceiptError
    | ConservationViolationError
    | PluginWireValidationError
  > {
    return Effect.try({
      try: () => this.refundOrFailCall(receiptId, outcome),
      catch: (err) =>
        err instanceof X402ClearingBrokerError ||
        err instanceof AuthorRoyaltySweeperError ||
        err instanceof CapabilityReceiptError ||
        err instanceof ConservationViolationError ||
        err instanceof PluginWireValidationError
          ? err
          : new X402ClearingBrokerError({
              code: "rail_driver_failed",
              receiptId,
              message: String(err)
            })
    })
  }

  private recordFailedPreAnswerSettlement(input: {
    readonly idempotencyKey: string
    readonly pluginId: string
    readonly releaseDigest: string
    readonly requestDigest: string
    readonly bindingDigest: string
    readonly paymentHash: string
    readonly authorPubkey: string
    readonly dependencies: ReadonlyArray<PluginDependencyRef>
    readonly quotedMsat: number
    readonly quotedUsdMicros: number
    readonly priorBalance: number
    readonly priorSpentMonth: number
    readonly settledAt: number
  }): SettledX402CallRecord {
    const failedEnvelope = emitCapabilityReceipt({
      releaseDigest: input.releaseDigest,
      authorPubkey: input.authorPubkey,
      paymentHash: input.paymentHash,
      priceMsat: input.quotedMsat,
      dependencies: input.dependencies,
      outcome: "failed_before_answer",
      settledAt: input.settledAt,
      requestDigest: input.requestDigest,
      signerPrivateKeyHex: this.signerPrivateKeyHex
    })
    const reconciled = reconcileBuyerUsdCreditForReceipt(failedEnvelope.receipt, {
      mode: this.mode,
      workKind: this.workKind,
      priorBalanceUsdMicros: input.priorBalance,
      holdUsdMicros: input.quotedUsdMicros,
      monthlyCapUsdMicros: this.monthlyCapUsdMicros,
      priorSpentMonthUsdMicros: input.priorSpentMonth
    })
    const record: SettledX402CallRecord = {
      idempotencyKey: input.idempotencyKey,
      pluginId: input.pluginId,
      releaseDigest: input.releaseDigest,
      requestDigest: input.requestDigest,
      bindingDigest: input.bindingDigest,
      paymentHash: input.paymentHash,
      quotedMsat: input.quotedMsat,
      quotedUsdMicros: input.quotedUsdMicros,
      debitedUsdMicros: 0,
      refundedUsdMicros: reconciled.refundedUsdMicros,
      receiptEnvelope: failedEnvelope,
      usdCreditSnapshot: reconciled.usdCredit,
      royaltyAccrued: false
    }
    this.recordsByReceiptId.set(failedEnvelope.receipt.receipt_id, record)
    return record
  }
}

export class CapabilityClearingBrokerService extends Context.Service<
  CapabilityClearingBrokerService,
  X402ClearingBroker
>()("@openagentsinc/agent/clearing/CapabilityClearingBrokerService") {}

export const makeX402ClearingBroker = (options?: X402ClearingBrokerOptions): X402ClearingBroker =>
  new X402ClearingBroker(options)

export const makeX402ClearingBrokerLayer = (
  options?: X402ClearingBrokerOptions
): Layer.Layer<CapabilityClearingBrokerService> =>
  Layer.sync(CapabilityClearingBrokerService, () => makeX402ClearingBroker(options))

export type { CapabilityReceiptV1 }
