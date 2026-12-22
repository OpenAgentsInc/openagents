import crypto from "node:crypto"
import {
  canonicalizeAtifJson,
  parseAndValidateAtif,
  scanAtifForSecrets
} from "@openagentsinc/shared/atif-traces.ts"
import { sha256Hex } from "@openagentsinc/shared/sha256.ts"
import {
  buildTraceUsageGrant,
  extractAtifValuationFeatures,
  featuresMatchDescriptor,
  normalizeSparkTransferId,
  scoreTraceValuation,
  TRACE_PURCHASE_TERMS_V1_SHA256,
  TRACE_PURCHASE_TERMS_VERSION,
  verifyTraceSaleAgreement,
  type BrokerQuoteV1,
  type CheckBrokerDigestsRequest,
  type CheckBrokerDigestsResponse,
  type PerTraceOfferV1,
  type QuoteRequestV1,
  type SaleSettlementReceiptV1,
  type SellTracesRequestV1,
  type TraceSaleAgreementV1,
  type TraceValuationDescriptorV1
} from "@openagentsinc/shared/trace-broker.ts"
import { Context, Effect, Layer, Schema } from "effect"
import { recordDataBrokerSaleInExplorer } from "../explorer/explorerChannel1Hooks.ts"
import {
  ExplorerLedgerService,
  type ExplorerLedgerServiceApi
} from "../explorer/ExplorerLedgerService.ts"
import { effectFetchText } from "../http/effectHttp.ts"
import { TraceArchiveStore } from "../TraceArchiveStore.ts"

export class DataBrokerError extends Schema.TaggedError<DataBrokerError>()("DataBrokerError", {
  status: Schema.Number,
  code: Schema.String,
  message: Schema.String
}) {}

export type SparkTreasuryPayoutOutcome =
  | {
      readonly status: "settled"
      readonly paymentHash: string
      readonly preimage: string
    }
  | {
      readonly status: "outcome_unknown"
    }

export interface BrokerSparkPayoutDriverShape {
  readonly payBolt11: (req: {
    readonly bolt11: string
    readonly amountSats: number
    readonly expectedPaymentHash: string
    readonly idempotencyUuid: string
  }) => Effect.Effect<SparkTreasuryPayoutOutcome, DataBrokerError>
  readonly lookupByIdempotencyKey: (
    idempotencyUuid: string
  ) => Effect.Effect<
    { readonly paymentHash: string; readonly preimage: string } | null,
    DataBrokerError
  >
}

export class BrokerSparkPayoutDriver extends Context.Service<
  BrokerSparkPayoutDriver,
  BrokerSparkPayoutDriverShape
>()("openagents/BrokerSparkPayoutDriver") {
  static readonly layerFromEnv: Layer.Layer<BrokerSparkPayoutDriver> = Layer.sync(
    BrokerSparkPayoutDriver,
    () => {
      const treasuryUrl = process.env["OA_DATA_BROKER_SPARK_PAYOUT_URL"]?.trim()
      const treasuryToken = process.env["OA_DATA_BROKER_SPARK_PAYOUT_TOKEN"]?.trim()

      return {
        payBolt11: Effect.fn("BrokerSparkPayoutDriver.payBolt11")(function* (req) {
          if (!treasuryUrl) {
            return yield* new DataBrokerError({
              status: 503,
              code: "spark_treasury_unconfigured",
              message: "OpenAgents Spark Treasury payout driver is not configured."
            })
          }
          return yield* effectFetchText(`${treasuryUrl.replace(/\/+$/, "")}/pay-bolt11`, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              ...(treasuryToken ? { authorization: `Bearer ${treasuryToken}` } : {})
            },
            body: JSON.stringify(req),
            timeoutMs: 30_000
          }).pipe(
            Effect.mapError(
              () => ({ _tag: "outcome_unknown" }) as unknown as DataBrokerError
            ),
            Effect.flatMap((res): Effect.Effect<SparkTreasuryPayoutOutcome, DataBrokerError> => {
              if (res.status === 202 || res.status === 504) {
                return Effect.succeed({ status: "outcome_unknown" })
              }
              let body: Record<string, unknown> = {}
              try {
                body = JSON.parse(res.text) as Record<string, unknown>
              } catch {
                body = {}
              }
              if (!res.ok) {
                return Effect.fail(
                  new DataBrokerError({
                    status: res.status >= 400 && res.status < 500 ? 400 : 502,
                    code: String(body["code"] ?? "spark_payout_failed"),
                    message: String(body["message"] ?? `Spark payout HTTP ${res.status}`)
                  })
                )
              }
              return Effect.succeed({
                status: "settled",
                paymentHash: String(body["paymentHash"] ?? req.expectedPaymentHash).toLowerCase(),
                preimage: String(body["preimage"] ?? "").toLowerCase()
              })
            }),
            Effect.catch((err) =>
              (err as unknown as { readonly _tag?: string })._tag === "outcome_unknown"
                ? Effect.succeed<SparkTreasuryPayoutOutcome>({ status: "outcome_unknown" })
                : Effect.fail(err)
            )
          )
        }),
        lookupByIdempotencyKey: Effect.fn("BrokerSparkPayoutDriver.lookupByIdempotencyKey")(
          function* (idempotencyUuid) {
            if (!treasuryUrl) return null
            return yield* effectFetchText(
              `${treasuryUrl.replace(/\/+$/, "")}/payments/${encodeURIComponent(idempotencyUuid)}`,
              {
                headers: treasuryToken ? { authorization: `Bearer ${treasuryToken}` } : undefined,
                timeoutMs: 15_000
              }
            ).pipe(
              Effect.map((res) => {
                if (!res.ok) return null
                try {
                  const body = JSON.parse(res.text) as Record<string, unknown>
                  if (body["status"] !== "settled" || typeof body["preimage"] !== "string") {
                    return null
                  }
                  return {
                    paymentHash: String(body["paymentHash"] ?? "").toLowerCase(),
                    preimage: body["preimage"].toLowerCase()
                  }
                } catch {
                  return null
                }
              }),
              Effect.orElseSucceed(() => null)
            )
          }
        )
      }
    }
  )
}

interface StoredQuoteRecord {
  readonly quote: BrokerQuoteV1
  readonly descriptorsByDigest: ReadonlyMap<string, TraceValuationDescriptorV1>
}

interface StoredPurchaseRecord {
  readonly sellerAccountId: string
  readonly sellerPubkeyHex: string
  readonly attribution: "npub" | "anonymous" | "none"
  readonly agreement: TraceSaleAgreementV1
  readonly bolt11: string
  readonly reservedDigests: ReadonlyArray<string>
  receipt: SaleSettlementReceiptV1
}

export interface DataBrokerServiceOptions {
  readonly enabled?: boolean | undefined
  readonly quoteHmacSecret?: string | undefined
  readonly splitSalt?: string | undefined
  readonly quoteTtlMs?: number | undefined
  readonly maxDailyAccountSats?: number | undefined
  readonly maxDailyGlobalSats?: number | undefined
  readonly brokerArchiveAccountId?: string | undefined
  readonly verifyCloudRequestIds?: ((ids: ReadonlyArray<string>) => boolean) | undefined
  readonly explorerLedger?: ExplorerLedgerServiceApi | undefined
}

export interface DataBrokerServiceShape {
  readonly isV04BrokerEnabled: () => boolean
  readonly checkDigests: (
    accountId: string,
    req: CheckBrokerDigestsRequest
  ) => Effect.Effect<CheckBrokerDigestsResponse, DataBrokerError>
  readonly estimate: (
    accountId: string,
    req: QuoteRequestV1
  ) => Effect.Effect<BrokerQuoteV1, DataBrokerError>
  readonly sell: (
    accountId: string,
    req: SellTracesRequestV1
  ) => Effect.Effect<SaleSettlementReceiptV1, DataBrokerError>
  readonly getPurchase: (
    accountId: string,
    purchaseId: string
  ) => Effect.Effect<SaleSettlementReceiptV1, DataBrokerError>
}

const computeQuoteHmac = (secret: string, quoteWithoutSig: Omit<BrokerQuoteV1, "brokerSignature">): string =>
  crypto.createHmac("sha256", secret).update(canonicalizeAtifJson(quoteWithoutSig)).digest("hex")

const assignDatasetSplit = (salt: string, trajectoryId: string): "dev" | "confirm" | "vault" => {
  const digest = crypto.createHmac("sha256", salt).update(trajectoryId).digest()
  const bucket = digest.readUInt16BE(0) % 100
  if (bucket < 80) return "dev"
  if (bucket < 90) return "confirm"
  return "vault"
}

const utcDayKey = (ms = Date.now()): string => new Date(ms).toISOString().slice(0, 10)

export class DataBrokerService extends Context.Service<
  DataBrokerService,
  DataBrokerServiceShape
>()("openagents/DataBrokerService") {
  static readonly makeLayer = (
    options?: DataBrokerServiceOptions
  ): Layer.Layer<DataBrokerService, never, TraceArchiveStore | BrokerSparkPayoutDriver> =>
    Layer.effect(
      DataBrokerService,
      Effect.gen(function* () {
        const archiveStore = yield* TraceArchiveStore
        const payoutDriver = yield* BrokerSparkPayoutDriver
        const explorerOpt = yield* Effect.serviceOption(ExplorerLedgerService)
        const explorerLedger =
          options?.explorerLedger ?? (explorerOpt._tag === "Some" ? explorerOpt.value : undefined)

        const hmacSecret =
          options?.quoteHmacSecret ??
          process.env["OA_DATA_BROKER_HMAC_SECRET"] ??
          crypto.randomBytes(32).toString("hex")
        const splitSalt =
          options?.splitSalt ??
          process.env["OA_DATA_BROKER_SPLIT_SALT"] ??
          "openagents-trace-broker-split-v1"
        const quoteTtlMs = options?.quoteTtlMs ?? 15 * 60 * 1_000
        const maxDailyAccountSats = options?.maxDailyAccountSats ?? 5_000
        const maxDailyGlobalSats = options?.maxDailyGlobalSats ?? 250_000
        const brokerArchiveAccountId =
          options?.brokerArchiveAccountId ?? "acct_openagents_data_broker"

        const verifyCloudIds =
          options?.verifyCloudRequestIds ??
          ((ids: ReadonlyArray<string>) =>
            ids.some((id) => /^req_[A-Za-z0-9_-]{4,}$/.test(id)))

        const purchasedDigests = new Set<string>()
        const reservedInFlightDigests = new Set<string>()
        const quotesById = new Map<string, StoredQuoteRecord>()
        const purchasesById = new Map<string, StoredPurchaseRecord>()
        const purchasesByQuoteId = new Map<string, StoredPurchaseRecord>()
        const dailyAccountSats = new Map<string, number>()
        const dailyGlobalSats = new Map<string, number>()

        const isEnabled = (): boolean => {
          if (options?.enabled !== undefined) return options.enabled
          const raw = process.env["OA_DATA_BROKER_V04_ENABLED"]?.trim().toLowerCase()
          return raw === "1" || raw === "true"
        }

        const commitSettledPurchase = (
          rec: StoredPurchaseRecord,
          paymentHash: string,
          preimage: string
        ): SaleSettlementReceiptV1 => {
          const day = utcDayKey()
          const acctKey = `${day}:${rec.sellerAccountId}`
          for (const d of rec.reservedDigests) {
            reservedInFlightDigests.delete(d)
            purchasedDigests.add(d)
          }
          dailyAccountSats.set(
            acctKey,
            (dailyAccountSats.get(acctKey) ?? 0) + rec.receipt.settledSats
          )
          dailyGlobalSats.set(day, (dailyGlobalSats.get(day) ?? 0) + rec.receipt.settledSats)
          const updated: SaleSettlementReceiptV1 = {
            ...rec.receipt,
            status: "settled",
            paymentHash,
            paymentPreimage: preimage,
            settledAtMs: Date.now()
          }
          rec.receipt = updated
          return updated
        }

        const reconcileInFlight = Effect.fn("DataBrokerService.reconcileInFlight")(
          function* (rec: StoredPurchaseRecord, retrySend: boolean) {
            if (rec.receipt.status === "settled") return rec.receipt
            const lookedUp = yield* payoutDriver.lookupByIdempotencyKey(
              rec.receipt.idempotencyUuid
            )
            if (lookedUp) {
              const settled = commitSettledPurchase(rec, lookedUp.paymentHash, lookedUp.preimage)
              yield* recordDataBrokerSaleInExplorer(explorerLedger, {
                sellerAccountId: rec.sellerAccountId,
                sellerPubkeyHex: rec.sellerPubkeyHex,
                visibility: settled.visibility,
                attribution: rec.attribution,
                settledSats: settled.settledSats,
                acceptedTraceCount: settled.acceptedTraceCount,
                firstStepsDigest: rec.reservedDigests[0] ?? settled.purchaseId,
                quoteId: settled.quoteId,
                paymentHash: lookedUp.paymentHash,
                preimage: lookedUp.preimage,
                agreementEventId: settled.agreementEventId,
                settledAtMs: settled.settledAtMs ?? Date.now()
              })
              return settled
            }
            if (!retrySend) {
              return rec.receipt
            }
            const retried = yield* payoutDriver.payBolt11({
              bolt11: rec.bolt11,
              amountSats: rec.receipt.settledSats,
              expectedPaymentHash: rec.agreement.payout.paymentHash,
              idempotencyUuid: rec.receipt.idempotencyUuid
            })
            if (retried.status === "settled") {
              const settled = commitSettledPurchase(rec, retried.paymentHash, retried.preimage)
              yield* recordDataBrokerSaleInExplorer(explorerLedger, {
                sellerAccountId: rec.sellerAccountId,
                sellerPubkeyHex: rec.sellerPubkeyHex,
                visibility: settled.visibility,
                attribution: rec.attribution,
                settledSats: settled.settledSats,
                acceptedTraceCount: settled.acceptedTraceCount,
                firstStepsDigest: rec.reservedDigests[0] ?? settled.purchaseId,
                quoteId: settled.quoteId,
                paymentHash: retried.paymentHash,
                preimage: retried.preimage,
                agreementEventId: settled.agreementEventId,
                settledAtMs: settled.settledAtMs ?? Date.now()
              })
              return settled
            }
            return rec.receipt
          }
        )

        return {
          isV04BrokerEnabled: isEnabled,

          checkDigests: Effect.fn("DataBrokerService.checkDigests")(function* (_accountId, req) {
            const unsold: Array<string> = []
            const purchased: Array<string> = []
            for (const rawDigest of req.stepsDigests) {
              const d = rawDigest.trim().toLowerCase()
              if (!d) continue
              if (purchasedDigests.has(d) || reservedInFlightDigests.has(d)) {
                purchased.push(d)
              } else {
                unsold.push(d)
              }
            }
            return { unsold, purchased }
          }),

          estimate: Effect.fn("DataBrokerService.estimate")(function* (accountId, req) {
            const pubkey = req.sellerPubkeyHex.trim().toLowerCase()
            if (!/^[0-9a-f]{64}$/.test(pubkey)) {
              return yield* new DataBrokerError({
                status: 400,
                code: "invalid_seller_pubkey",
                message: "sellerPubkeyHex must be 64 lowercase hex characters."
              })
            }
            if (req.traces.length === 0 || req.traces.length > 50) {
              return yield* new DataBrokerError({
                status: 400,
                code: "invalid_trace_batch_size",
                message: "Quote request must contain between 1 and 50 traces."
              })
            }

            const day = utcDayKey()
            const spentAcct = dailyAccountSats.get(`${day}:${accountId}`) ?? 0
            const spentGlobal = dailyGlobalSats.get(day) ?? 0
            let remainingBudget = Math.max(
              0,
              Math.min(maxDailyAccountSats - spentAcct, maxDailyGlobalSats - spentGlobal)
            )

            const descriptorsByDigest = new Map<string, TraceValuationDescriptorV1>()
            const seenInBatch = new Set<string>()
            const offers: Array<PerTraceOfferV1> = []
            let totalPayoutSats = 0

            for (const desc of req.traces) {
              const digest = desc.stepsDigest.trim().toLowerCase()
              descriptorsByDigest.set(digest, desc)
              if (seenInBatch.has(digest) || purchasedDigests.has(digest) || reservedInFlightDigests.has(digest)) {
                offers.push({
                  trajectoryId: desc.trajectoryId,
                  stepsDigest: digest,
                  artifactSha256: desc.artifactSha256,
                  accepted: false,
                  payoutSats: 0,
                  provenance: "self_reported",
                  rejectionReason: "already_purchased",
                  scoreBreakdown: {
                    outcomeScore: 0,
                    recoveryScore: 0,
                    complexityScore: 0,
                    noveltyScore: 0,
                    provenanceMultiplier: 0.5,
                    visibilityMultiplier: req.visibility === "public" ? 1.25 : 1.0
                  }
                })
                continue
              }
              seenInBatch.add(digest)

              const provenance = verifyCloudIds(desc.cloudRequestIds)
                ? ("openagents_verified" as const)
                : ("self_reported" as const)
              const scored = scoreTraceValuation({
                features: desc.features,
                visibility: req.visibility,
                provenance
              })

              if (!scored.accepted) {
                offers.push({
                  trajectoryId: desc.trajectoryId,
                  stepsDigest: digest,
                  artifactSha256: desc.artifactSha256,
                  accepted: false,
                  payoutSats: 0,
                  provenance,
                  ...(scored.rejectionReason ? { rejectionReason: scored.rejectionReason } : {}),
                  scoreBreakdown: scored.scoreBreakdown
                })
                continue
              }

              if (remainingBudget < scored.payoutSats) {
                offers.push({
                  trajectoryId: desc.trajectoryId,
                  stepsDigest: digest,
                  artifactSha256: desc.artifactSha256,
                  accepted: false,
                  payoutSats: 0,
                  provenance,
                  rejectionReason: "daily_budget_exhausted",
                  scoreBreakdown: scored.scoreBreakdown
                })
                continue
              }

              remainingBudget -= scored.payoutSats
              totalPayoutSats += scored.payoutSats
              offers.push({
                trajectoryId: desc.trajectoryId,
                stepsDigest: digest,
                artifactSha256: desc.artifactSha256,
                accepted: true,
                payoutSats: scored.payoutSats,
                provenance,
                scoreBreakdown: scored.scoreBreakdown
              })
            }

            const attribution =
              req.visibility === "private"
                ? "none"
                : req.attribution && req.attribution !== "none"
                  ? req.attribution
                  : "npub"
            const { usageGrant, prohibitions } = buildTraceUsageGrant(req.visibility)
            const quoteId = `q_${crypto.randomUUID().replace(/-/g, "")}`
            const unsignedQuote: Omit<BrokerQuoteV1, "brokerSignature"> = {
              quoteId,
              sellerAccountId: accountId,
              sellerPubkeyHex: pubkey,
              visibility: req.visibility,
              attribution,
              termsVersion: TRACE_PURCHASE_TERMS_VERSION,
              termsSha256: TRACE_PURCHASE_TERMS_V1_SHA256,
              usageGrant,
              prohibitions: [...prohibitions],
              perTraceOffers: offers,
              totalPayoutSats,
              expiresAtMs: Date.now() + quoteTtlMs
            }
            const brokerSignature = computeQuoteHmac(hmacSecret, unsignedQuote)
            const signedQuote: BrokerQuoteV1 = { ...unsignedQuote, brokerSignature }
            quotesById.set(quoteId, { quote: signedQuote, descriptorsByDigest })
            return signedQuote
          }),

          sell: Effect.fn("DataBrokerService.sell")(function* (accountId, req) {
            const existingPurchase = purchasesByQuoteId.get(req.quoteId)
            if (existingPurchase) {
              if (existingPurchase.sellerAccountId !== accountId) {
                return yield* new DataBrokerError({
                  status: 403,
                  code: "quote_account_mismatch",
                  message: "Purchase belongs to another account."
                })
              }
              return yield* reconcileInFlight(existingPurchase, true)
            }

            const storedQuote = quotesById.get(req.quoteId)
            if (!storedQuote) {
              return yield* new DataBrokerError({
                status: 404,
                code: "quote_not_found",
                message: `Quote "${req.quoteId}" was not found or has expired.`
              })
            }
            const { quote, descriptorsByDigest } = storedQuote
            if (quote.sellerAccountId !== accountId) {
              return yield* new DataBrokerError({
                status: 403,
                code: "quote_account_mismatch",
                message: "Quote was issued to a different seller account."
              })
            }
            if (Date.now() > quote.expiresAtMs) {
              return yield* new DataBrokerError({
                status: 410,
                code: "quote_expired",
                message: "Quote has expired. Request a fresh estimate."
              })
            }

            const { brokerSignature: _, ...unsignedPart } = quote
            const expectedHmac = computeQuoteHmac(hmacSecret, unsignedPart)
            const sigBufA = Buffer.from(req.brokerSignature, "utf8")
            const sigBufB = Buffer.from(expectedHmac, "utf8")
            if (sigBufA.length !== sigBufB.length || !crypto.timingSafeEqual(sigBufA, sigBufB)) {
              return yield* new DataBrokerError({
                status: 400,
                code: "invalid_quote_signature",
                message: "Quote HMAC signature is invalid."
              })
            }

            const agreementCheck = verifyTraceSaleAgreement(req.agreementEvent, quote)
            if (!agreementCheck.ok) {
              return yield* new DataBrokerError({
                status: 400,
                code: "invalid_sale_agreement",
                message: agreementCheck.reason
              })
            }
            const agreement = agreementCheck.agreement
            if (agreement.payout.rail !== "spark_bolt11") {
              return yield* new DataBrokerError({
                status: 400,
                code: "unsupported_payout_rail",
                message: "HTTP DataBrokerService requires spark_bolt11; use Sovereign Agent Dave over Nostr for 0-fee spark_l2 settlement."
              })
            }
            const payoutBolt11 = agreement.payout.bolt11

            const acceptedOffers = quote.perTraceOffers.filter((o) => o.accepted)
            if (acceptedOffers.length === 0 || quote.totalPayoutSats <= 0) {
              return yield* new DataBrokerError({
                status: 400,
                code: "quote_has_no_payable_traces",
                message: "Quote has zero accepted payable traces."
              })
            }

            const artifactByDigest = new Map(
              req.artifacts.map((a) => [a.stepsDigest.trim().toLowerCase(), a.rawAtif])
            )
            const verifiedUploads: Array<{
              readonly digest: string
              readonly trajectoryId: string
              readonly artifactSha256: string
              readonly canonicalAtif: string
              readonly split: "dev" | "confirm" | "vault"
            }> = []

            for (const offer of acceptedOffers) {
              if (purchasedDigests.has(offer.stepsDigest) || reservedInFlightDigests.has(offer.stepsDigest)) {
                return yield* new DataBrokerError({
                  status: 409,
                  code: "duplicate_trace",
                  message: `Trace ${offer.stepsDigest} has already been purchased.`
                })
              }

              const rawAtif = artifactByDigest.get(offer.stepsDigest)
              if (rawAtif === undefined) {
                return yield* new DataBrokerError({
                  status: 400,
                  code: "missing_trace_artifact",
                  message: `Missing ATIF artifact payload for digest ${offer.stepsDigest}.`
                })
              }

              const secretCheck = scanAtifForSecrets(rawAtif)
              if (!secretCheck.ok) {
                return yield* new DataBrokerError({
                  status: 422,
                  code: "trace_tripwire_rejected",
                  message: `Server secret tripwire rejected trace (${secretCheck.rule} on line ${secretCheck.line}): ${secretCheck.reason}`
                })
              }

              const parsedRes = parseAndValidateAtif(rawAtif, {
                skipSecretScan: false,
                expectedStepsDigest: offer.stepsDigest
              })
              if (!parsedRes.ok) {
                return yield* new DataBrokerError({
                  status: parsedRes.status === 422 ? 422 : 400,
                  code: parsedRes.status === 422 ? "trace_tripwire_rejected" : parsedRes.code,
                  message: parsedRes.message
                })
              }

              const actual = extractAtifValuationFeatures(parsedRes.parsed.canonicalAtifJsonl)
              const expectedDesc = descriptorsByDigest.get(offer.stepsDigest)
              if (
                !expectedDesc ||
                actual.artifactSha256 !== offer.artifactSha256 ||
                !featuresMatchDescriptor(expectedDesc.features, actual.features)
              ) {
                return yield* new DataBrokerError({
                  status: 400,
                  code: "quote_feature_mismatch",
                  message: `Uploaded ATIF artifact for ${offer.stepsDigest} does not match quoted structural features or SHA-256.`
                })
              }

              verifiedUploads.push({
                digest: offer.stepsDigest,
                trajectoryId: actual.trajectoryId,
                artifactSha256: actual.artifactSha256,
                canonicalAtif: parsedRes.parsed.canonicalAtifJsonl,
                split: assignDatasetSplit(splitSalt, actual.trajectoryId)
              })
            }

            const reservedDigests = verifiedUploads.map((u) => u.digest)
            for (const d of reservedDigests) {
              reservedInFlightDigests.add(d)
            }

            const publicTraceIds: Array<string> = []
            for (const item of verifiedUploads) {
              const ingested = yield* archiveStore
                .ingestTrace(brokerArchiveAccountId, {
                  rawAtif: item.canonicalAtif,
                  source: descriptorsByDigest.get(item.digest)?.sourceHarness ?? "openagents",
                  access: "private",
                  tags: [
                    "broker-purchased",
                    `visibility:${quote.visibility}`,
                    ...(quote.visibility === "public" ? ["license:CC-BY-4.0"] : []),
                    `split:${item.split}`,
                    `terms:${quote.termsVersion}`
                  ],
                  expectedStepsDigest: item.digest,
                  expectedArtifactSha256: item.artifactSha256
                })
                .pipe(
                  Effect.mapError((err) => {
                    for (const d of reservedDigests) reservedInFlightDigests.delete(d)
                    return new DataBrokerError({
                      status: 500,
                      code: "archive_ingest_failed",
                      message: err.message
                    })
                  })
                )
              if (quote.visibility === "public") {
                publicTraceIds.push(ingested.trace.id)
              }
            }

            const purchaseId = `pur_${quote.quoteId}`
            const idempotencyUuid = normalizeSparkTransferId(purchaseId)
            const initialReceipt: SaleSettlementReceiptV1 = {
              purchaseId,
              quoteId: quote.quoteId,
              status: "payout_in_flight",
              visibility: quote.visibility,
              acceptedTraceCount: verifiedUploads.length,
              settledSats: quote.totalPayoutSats,
              idempotencyUuid,
              paymentHash: agreement.payout.paymentHash,
              paymentPreimage: null,
              agreementEventId: req.agreementEvent.id,
              publicTraceIds,
              settledAtMs: null
            }

            const record: StoredPurchaseRecord = {
              sellerAccountId: accountId,
              sellerPubkeyHex: quote.sellerPubkeyHex,
              attribution: quote.attribution,
              agreement,
              bolt11: payoutBolt11,
              reservedDigests,
              receipt: initialReceipt
            }
            purchasesById.set(purchaseId, record)
            purchasesByQuoteId.set(quote.quoteId, record)

            const payoutRes = yield* payoutDriver
              .payBolt11({
                bolt11: payoutBolt11,
                amountSats: quote.totalPayoutSats,
                expectedPaymentHash: agreement.payout.paymentHash,
                idempotencyUuid
              })
              .pipe(
                Effect.catch((err) => {
                  // Definite send rejection: release reservation so seller can submit a fresh invoice
                  purchasesById.delete(purchaseId)
                  purchasesByQuoteId.delete(quote.quoteId)
                  for (const d of reservedDigests) reservedInFlightDigests.delete(d)
                  return Effect.fail(err)
                })
              )

            if (payoutRes.status === "outcome_unknown") {
              return record.receipt
            }

            const computedHash = sha256Hex(Buffer.from(payoutRes.preimage, "hex"))
            if (computedHash !== agreement.payout.paymentHash) {
              return yield* new DataBrokerError({
                status: 502,
                code: "preimage_hash_mismatch",
                message: "Spark payout preimage did not hash to invoice paymentHash."
              })
            }

            const settled = commitSettledPurchase(record, payoutRes.paymentHash, payoutRes.preimage)
            yield* recordDataBrokerSaleInExplorer(explorerLedger, {
              sellerAccountId: accountId,
              sellerPubkeyHex: quote.sellerPubkeyHex,
              visibility: settled.visibility,
              attribution: quote.attribution,
              settledSats: settled.settledSats,
              acceptedTraceCount: settled.acceptedTraceCount,
              firstStepsDigest: reservedDigests[0] ?? settled.purchaseId,
              quoteId: settled.quoteId,
              paymentHash: payoutRes.paymentHash,
              preimage: payoutRes.preimage,
              agreementEventId: settled.agreementEventId,
              settledAtMs: settled.settledAtMs ?? Date.now()
            })
            return settled
          }),

          getPurchase: Effect.fn("DataBrokerService.getPurchase")(function* (
            accountId,
            purchaseId
          ) {
            const rec = purchasesById.get(purchaseId)
            if (!rec) {
              return yield* new DataBrokerError({
                status: 404,
                code: "purchase_not_found",
                message: `Purchase "${purchaseId}" was not found.`
              })
            }
            if (rec.sellerAccountId !== accountId) {
              return yield* new DataBrokerError({
                status: 403,
                code: "purchase_forbidden",
                message: "Purchase belongs to another account."
              })
            }
            return yield* reconcileInFlight(rec, false)
          })
        }
      })
    )

  static readonly layerFromEnv: Layer.Layer<
    DataBrokerService,
    never,
    TraceArchiveStore
  > = DataBrokerService.makeLayer().pipe(Layer.provide(BrokerSparkPayoutDriver.layerFromEnv))
}
