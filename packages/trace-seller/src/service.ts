import { scanAtifForSecrets } from "@openagentsinc/shared/atif-traces.ts"
import type { PluginDependencyRef } from "@openagentsinc/shared/plugin-vnext.ts"
import {
  isPsionicVersionAtLeast05,
  TRACE_PURCHASE_TERMS_V1_SHA256,
  TRACE_PURCHASE_TERMS_VERSION,
  type AgreementTraceEntry,
  type BrokerQuoteV1,
  type SaleSettlementReceiptV1,
  type SellTraceArtifactUpload,
  type TraceAttribution,
  type TraceVisibility
} from "@openagentsinc/shared/trace-broker.ts"
import { Context, Effect, Layer } from "effect"
import { autoSignTraceSaleAgreement } from "./agreementSigner.ts"
import {
  buildKind3198AtifLineageTags,
  buildPlg06UpstreamTraceLineageDeps,
  evaluateTracePayoutQuote,
  type Kind3198TraceLineageRecord,
  type TraceQuoteEvaluationResult
} from "./atifLineage.ts"
import { DataBrokerClient } from "./brokerClient.ts"
import {
  appendTraceLedgerReceipt,
  readTraceLedgerReceipts,
  readTraceSellerConfig,
  resolveTraceSellerDir,
  writeTraceSellerConfig,
  type TraceLedgerReceipt,
  type TraceSellerConfigV1
} from "./config.ts"
import {
  deliverTracesToDaveOnNostr,
  discoverDaveOnNostr,
  formatDaveOfferCard,
  negotiateWithDaveOnNostr,
  type DaveCompletedSale,
  type DaveNegotiationOffer,
  type DiscoveredDaveAgent
} from "./daveNostrClient.ts"
import {
  TraceSellerBrokerError,
  TraceSellerSeedCustodyError,
  TraceSellerTermsNotAcceptedError,
  TraceSellerVersionGateError,
  type TraceSellerError
} from "./errors.ts"
import { prepareTraceForSale, type PreparedTraceBundle } from "./preparer.ts"
import { scanLocalSessions, type ScannedSessionCandidate } from "./scanner.ts"
import { SeedCustody } from "./wallet/custody.ts"
import {
  SparkWalletService,
  type SettledSparkPayment,
  type SparkWalletNetwork,
  type SparkWalletStatus
} from "./wallet/sparkWallet.ts"

export interface EnableTraceSellerInput {
  readonly psionicVersion: string
  readonly allowV05Preview?: boolean | undefined
  readonly allowV04Preview?: boolean | undefined
  readonly acceptTermsVersion: string
  readonly brokerBaseUrl?: string | undefined
  readonly defaultVisibility?: TraceVisibility | undefined
  readonly defaultAttribution?: TraceAttribution | undefined
  readonly network?: SparkWalletNetwork | undefined
}

export interface TraceSellerStatusSummary {
  readonly config: TraceSellerConfigV1
  readonly wallet: SparkWalletStatus
  readonly totalSoldTraces: number
  readonly totalEarnedSats: number
  readonly recentReceipts: ReadonlyArray<TraceLedgerReceipt>
}

export interface EstimatePreparedResult {
  readonly quote: BrokerQuoteV1
  readonly alreadyOwnedDigests: ReadonlyArray<string>
  readonly quotedBundles: ReadonlyArray<PreparedTraceBundle>
  readonly lineageQuotes?: ReadonlyArray<TraceQuoteEvaluationResult> | undefined
  readonly kind3198LineageTags?: ReadonlyArray<ReadonlyArray<ReadonlyArray<string>>> | undefined
  readonly plg06UpstreamDeps?: ReadonlyArray<PluginDependencyRef> | undefined
}

export interface CompletedSaleSummary {
  readonly brokerResponse: SaleSettlementReceiptV1
  readonly agreementEventId: string
  readonly sellerNpub: string
  readonly invoiceBolt11: string
  readonly walletAfterSync: SparkWalletStatus
  readonly kind3198LineageTags?: ReadonlyArray<ReadonlyArray<ReadonlyArray<string>>> | undefined
  readonly plg06UpstreamDeps?: ReadonlyArray<PluginDependencyRef> | undefined
}

export interface DaveNegotiatePreparedResult {
  readonly offer: DaveNegotiationOffer
  readonly offerCard: string
  readonly quotedBundles: ReadonlyArray<PreparedTraceBundle>
  readonly lineageQuotes?: ReadonlyArray<TraceQuoteEvaluationResult> | undefined
  readonly kind3198LineageTags?: ReadonlyArray<ReadonlyArray<ReadonlyArray<string>>> | undefined
  readonly plg06UpstreamDeps?: ReadonlyArray<PluginDependencyRef> | undefined
}

export interface DaveCompletedSaleSummary {
  readonly sale: DaveCompletedSale
  readonly offerCard: string
  readonly walletAfterSync: SparkWalletStatus
  readonly kind3198LineageTags?: ReadonlyArray<ReadonlyArray<ReadonlyArray<string>>> | undefined
  readonly plg06UpstreamDeps?: ReadonlyArray<PluginDependencyRef> | undefined
}

export interface TraceSellerOrchestratorShape {
  readonly enable: (
    input: EnableTraceSellerInput
  ) => Effect.Effect<TraceSellerConfigV1, TraceSellerError>
  readonly disable: () => Effect.Effect<TraceSellerConfigV1, TraceSellerError>
  readonly status: () => Effect.Effect<TraceSellerStatusSummary, TraceSellerError>
  readonly scan: (opts?: {
    readonly sessionDirs?: ReadonlyArray<string> | undefined
    readonly limit?: number | undefined
  }) => Effect.Effect<ReadonlyArray<ScannedSessionCandidate>, TraceSellerError>
  readonly prepare: (opts: {
    readonly filePaths: ReadonlyArray<string>
    readonly visibility?: TraceVisibility | undefined
  }) => Effect.Effect<ReadonlyArray<PreparedTraceBundle>, TraceSellerError>
  readonly getCachedPreparedBundle: (stepsDigest: string) => PreparedTraceBundle | undefined
  readonly estimate: (opts: {
    readonly bundles: ReadonlyArray<PreparedTraceBundle>
    readonly visibility?: TraceVisibility | undefined
    readonly attribution?: TraceAttribution | undefined
  }) => Effect.Effect<EstimatePreparedResult, TraceSellerError>
  readonly getCachedQuote: (quoteId: string) => BrokerQuoteV1 | undefined
  readonly sell: (opts: {
    readonly quote: BrokerQuoteV1
    readonly bundles: ReadonlyArray<PreparedTraceBundle>
  }) => Effect.Effect<CompletedSaleSummary, TraceSellerError>
  readonly daveDiscover: (opts?: {
    readonly relayUrls?: ReadonlyArray<string> | undefined
    readonly daveNpubOrPubkey?: string | undefined
  }) => Effect.Effect<DiscoveredDaveAgent, TraceSellerError>
  readonly daveNegotiate: (opts: {
    readonly bundles: ReadonlyArray<PreparedTraceBundle>
    readonly sellerMessage?: string | undefined
    readonly visibility?: TraceVisibility | undefined
    readonly attribution?: TraceAttribution | undefined
    readonly davePubkeyHex?: string | undefined
    readonly relayUrls?: ReadonlyArray<string> | undefined
  }) => Effect.Effect<DaveNegotiatePreparedResult, TraceSellerError>
  readonly daveSell: (opts: {
    readonly quoteId: string
    readonly relayUrls?: ReadonlyArray<string> | undefined
  }) => Effect.Effect<DaveCompletedSaleSummary, TraceSellerError>
  readonly walletStatus: () => Effect.Effect<SparkWalletStatus, TraceSellerError>
  readonly walletWithdraw: (opts: {
    readonly destination: string
    readonly amountSats?: number | undefined
    readonly idempotencyKey: string
  }) => Effect.Effect<SettledSparkPayment, TraceSellerError>
}

export class TraceSellerOrchestrator extends Context.Service<
  TraceSellerOrchestrator,
  TraceSellerOrchestratorShape
>()("@openagentsinc/trace-seller/TraceSellerOrchestrator") {}

export interface TraceSellerOrchestratorOptions {
  readonly traceSellerDir?: string | undefined
  readonly defaultSessionDirs?: ReadonlyArray<string> | undefined
}

const ioErr = (code: string, err: unknown) =>
  new TraceSellerSeedCustodyError({
    code,
    message: err instanceof Error ? err.message : String(err)
  })

export const makeTraceSellerOrchestratorLayer = (
  options?: TraceSellerOrchestratorOptions
): Layer.Layer<
  TraceSellerOrchestrator,
  never,
  SeedCustody | SparkWalletService | DataBrokerClient
> =>
  Layer.effect(
    TraceSellerOrchestrator,
    Effect.gen(function* () {
      const custody = yield* SeedCustody
      const wallet = yield* SparkWalletService
      const broker = yield* DataBrokerClient
      const dir = resolveTraceSellerDir(options?.traceSellerDir)

      const preparedByDigest = new Map<string, PreparedTraceBundle>()
      const quotesById = new Map<string, BrokerQuoteV1>()
      const daveOffersByQuoteId = new Map<
        string,
        {
          readonly offer: DaveNegotiationOffer
          readonly bundles: ReadonlyArray<PreparedTraceBundle>
          readonly relayUrls?: ReadonlyArray<string> | undefined
        }
      >()

      const EXPOSURE_LEDGER_DNC_RE =
        /_*do[_-]?not[_-]?capture_*|"_DO_NOT_SELL"\s*:\s*true|"com\.openagents\.earn\.concierge"\s*:\s*true/i

      const evaluateBundlesAndLineage = (
        bundles: ReadonlyArray<PreparedTraceBundle>,
        sellerPubkeyHex: string,
        visibility: TraceVisibility,
        perTraceOffers?: ReadonlyArray<{ readonly stepsDigest: string; readonly payoutSats: number }>,
        eventIdHex?: string
      ) =>
        Effect.gen(function* () {
          const offerSatsByDigest = new Map(
            (perTraceOffers ?? []).map((o) => [o.stepsDigest, o.payoutSats])
          )
          const lineageQuotes: Array<TraceQuoteEvaluationResult> = []
          const records: Array<Kind3198TraceLineageRecord> = []
          for (const b of bundles) {
            const secretScrubClean = scanAtifForSecrets(b.canonicalAtifJsonl).ok
            const exposureLedgerZlr1Clean = !EXPOSURE_LEDGER_DNC_RE.test(b.canonicalAtifJsonl)
            const baseSats = offerSatsByDigest.get(b.valuation.stepsDigest) ?? 100
            const q = evaluateTracePayoutQuote({
              baseSats,
              visibility,
              secretScrubClean,
              exposureLedgerZlr1Clean
            })
            if (!q.ok) {
              return yield* new TraceSellerBrokerError({
                status: q.httpStatus,
                code: q.code,
                message: `ATIF trace ${b.valuation.trajectoryId} rejected by fail-closed ${q.code} gate.`
              })
            }
            lineageQuotes.push(q)
            records.push({
              ...(eventIdHex !== undefined ? { eventIdHex } : {}),
              trajectoryId: b.valuation.trajectoryId,
              stepsDigest: b.valuation.stepsDigest,
              sellerPubkeyHex,
              visibility,
              sourceHarness: b.descriptor.sourceHarness,
              qualityWeight: Math.max(1, b.valuation.features.toolCallCount)
            })
          }
          const kind3198LineageTags = records.map((r) => buildKind3198AtifLineageTags(r))
          const plg06UpstreamDeps = buildPlg06UpstreamTraceLineageDeps(records)
          return { lineageQuotes, kind3198LineageTags, plg06UpstreamDeps }
        })

      const readCfg = () =>
        Effect.tryPromise({
          try: () => readTraceSellerConfig(dir),
          catch: (e) => ioErr("config_read_failed", e)
        })

      return {
        enable: Effect.fn("TraceSellerOrchestrator.enable")(function* (input) {
          if (
            !isPsionicVersionAtLeast05(input.psionicVersion) &&
            !input.allowV05Preview &&
            !input.allowV04Preview
          ) {
            return yield* new TraceSellerVersionGateError({
              detectedVersion: input.psionicVersion,
              message: `Trace Seller requires Psionic Code >= 0.5.0 (detected ${input.psionicVersion}; nothing of Trace Seller ships in v0.3 or v0.4).`
            })
          }
          if (input.acceptTermsVersion !== TRACE_PURCHASE_TERMS_VERSION) {
            return yield* new TraceSellerVersionGateError({
              detectedVersion: input.psionicVersion,
              message: `Unsupported terms version "${input.acceptTermsVersion}". Expected "${TRACE_PURCHASE_TERMS_VERSION}".`
            })
          }

          const identity = yield* custody.getAgentIdentity()
          const prev = yield* readCfg()
          return yield* Effect.tryPromise({
            try: () =>
              writeTraceSellerConfig(
                {
                  ...prev,
                  enabled: true,
                  brokerBaseUrl: input.brokerBaseUrl ?? prev.brokerBaseUrl,
                  defaultVisibility: input.defaultVisibility ?? prev.defaultVisibility,
                  defaultAttribution: input.defaultAttribution ?? prev.defaultAttribution,
                  network: input.network ?? prev.network,
                  acceptedTermsVersion: TRACE_PURCHASE_TERMS_VERSION,
                  acceptedTermsSha256: TRACE_PURCHASE_TERMS_V1_SHA256,
                  acceptedTermsAtMs: Date.now(),
                  agentPubkeyHex: identity.pubkeyHex,
                  agentNpub: identity.npub,
                  updatedAtMs: Date.now()
                },
                dir
              ),
            catch: (e) => ioErr("config_write_failed", e)
          })
        }),

        disable: Effect.fn("TraceSellerOrchestrator.disable")(function* () {
          const prev = yield* readCfg()
          return yield* Effect.tryPromise({
            try: () => writeTraceSellerConfig({ ...prev, enabled: false }, dir),
            catch: (e) => ioErr("config_write_failed", e)
          })
        }),

        status: Effect.fn("TraceSellerOrchestrator.status")(function* () {
          const config = yield* readCfg()
          const walletInfo = yield* wallet.getStatus()
          const receipts = yield* Effect.tryPromise({
            try: () => readTraceLedgerReceipts(dir),
            catch: (e) => ioErr("ledger_read_failed", e)
          })
          let totalSoldTraces = 0
          let totalEarnedSats = 0
          for (const r of receipts) {
            totalSoldTraces += r.stepsDigests.length
            totalEarnedSats += r.totalPayoutSats
          }
          return {
            config,
            wallet: walletInfo,
            totalSoldTraces,
            totalEarnedSats,
            recentReceipts: receipts.slice(-10)
          }
        }),

        scan: Effect.fn("TraceSellerOrchestrator.scan")(function* (opts) {
          return yield* Effect.tryPromise({
            try: () =>
              scanLocalSessions({
                sessionDirs: opts?.sessionDirs ?? options?.defaultSessionDirs,
                traceSellerDir: dir,
                limit: opts?.limit
              }),
            catch: (e) => ioErr("scan_failed", e)
          })
        }),

        prepare: Effect.fn("TraceSellerOrchestrator.prepare")(function* (opts) {
          const cfg = yield* readCfg()
          const visibility = opts.visibility ?? cfg.defaultVisibility
          const prepared: Array<PreparedTraceBundle> = []
          for (const filePath of opts.filePaths) {
            const bundle = yield* prepareTraceForSale({
              filePath,
              visibility,
              traceSellerDir: dir
            })
            preparedByDigest.set(bundle.valuation.stepsDigest, bundle)
            prepared.push(bundle)
          }
          return prepared
        }),

        getCachedPreparedBundle: (stepsDigest) => preparedByDigest.get(stepsDigest),

        estimate: Effect.fn("TraceSellerOrchestrator.estimate")(function* (opts) {
          const cfg = yield* readCfg()
          const identity = yield* custody.getAgentIdentity()
          const visibility = opts.visibility ?? cfg.defaultVisibility
          const attribution =
            visibility === "private"
              ? "none"
              : opts.attribution && opts.attribution !== "none"
                ? opts.attribution
                : cfg.defaultAttribution !== "none"
                  ? cfg.defaultAttribution
                  : "npub"

          const digests = opts.bundles.map((b) => b.valuation.stepsDigest)
          const checkRes = yield* broker.checkDigests({ stepsDigests: digests })
          const ownedSet = new Set(checkRes.purchased)
          const eligibleBundles = opts.bundles.filter(
            (b) => !ownedSet.has(b.valuation.stepsDigest)
          )
          if (eligibleBundles.length === 0) {
            return yield* new TraceSellerBrokerError({
              status: 409,
              code: "all_traces_already_owned",
              message:
                "All prepared traces have already been purchased by the OpenAgents Data Broker."
            })
          }

          const quote = yield* broker.estimate({
            sellerPubkeyHex: identity.pubkeyHex,
            visibility,
            attribution,
            traces: eligibleBundles.map((b) => b.descriptor)
          })
          const evaluated = yield* evaluateBundlesAndLineage(
            eligibleBundles,
            identity.pubkeyHex,
            visibility,
            quote.perTraceOffers
          )
          quotesById.set(quote.quoteId, quote)
          return {
            quote,
            alreadyOwnedDigests: checkRes.purchased,
            quotedBundles: eligibleBundles,
            lineageQuotes: evaluated.lineageQuotes,
            kind3198LineageTags: evaluated.kind3198LineageTags,
            plg06UpstreamDeps: evaluated.plg06UpstreamDeps
          }
        }),

        getCachedQuote: (quoteId) => quotesById.get(quoteId),

        sell: Effect.fn("TraceSellerOrchestrator.sell")(function* (opts) {
          const cfg = yield* readCfg()
          const acceptedOffers = opts.quote.perTraceOffers.filter((o) => o.accepted)
          if (acceptedOffers.length === 0 || opts.quote.totalPayoutSats <= 0) {
            return yield* new TraceSellerBrokerError({
              status: 400,
              code: "zero_value_quote",
              message: "Quote contains zero accepted traces or 0 sats payout."
            })
          }

          const bundleByDigest = new Map(
            opts.bundles.map((b) => [b.valuation.stepsDigest, b])
          )
          const agreementTraces: Array<AgreementTraceEntry> = []
          const uploads: Array<SellTraceArtifactUpload> = []

          const soldBundles: Array<PreparedTraceBundle> = []

          for (const offer of acceptedOffers) {
            const bundle =
              bundleByDigest.get(offer.stepsDigest) ?? preparedByDigest.get(offer.stepsDigest)
            if (!bundle) {
              return yield* new TraceSellerBrokerError({
                status: 400,
                code: "missing_prepared_bundle",
                message: `Prepared trace bundle for digest ${offer.stepsDigest} was not found.`
              })
            }
            soldBundles.push(bundle)
            agreementTraces.push({
              trajectoryId: bundle.valuation.trajectoryId,
              stepsDigest: bundle.valuation.stepsDigest,
              artifactSha256: bundle.valuation.artifactSha256,
              byteLength: bundle.valuation.byteLength,
              payoutSats: offer.payoutSats
            })
            uploads.push({
              stepsDigest: bundle.valuation.stepsDigest,
              rawAtif: bundle.canonicalAtifJsonl
            })
          }

          const identity = yield* custody.getAgentIdentity()
          yield* evaluateBundlesAndLineage(
            soldBundles,
            identity.pubkeyHex,
            opts.quote.visibility,
            acceptedOffers
          )

          const invoice = yield* wallet.createBolt11Invoice(
            opts.quote.totalPayoutSats,
            `OpenAgents Trace Sale ${opts.quote.quoteId}`
          )

          const signed = yield* autoSignTraceSaleAgreement({
            config: cfg,
            quote: opts.quote,
            bolt11: invoice.bolt11,
            paymentHash: invoice.paymentHash,
            traces: agreementTraces
          }).pipe(Effect.provideService(SeedCustody, custody))

          const brokerRes = yield* broker.sell({
            quoteId: opts.quote.quoteId,
            brokerSignature: opts.quote.brokerSignature,
            agreementEvent: signed.signedEvent,
            artifacts: uploads
          })

          if (brokerRes.status === "settled") {
            yield* wallet.sync()
            yield* Effect.tryPromise({
              try: () =>
                appendTraceLedgerReceipt(
                  {
                    purchaseId: brokerRes.purchaseId,
                    quoteId: opts.quote.quoteId,
                    soldAtMs: Date.now(),
                    visibility: opts.quote.visibility,
                    attribution: opts.quote.attribution,
                    totalPayoutSats: brokerRes.settledSats,
                    paymentHash: brokerRes.paymentHash,
                    paymentPreimage: brokerRes.paymentPreimage,
                    agreementEventId: signed.signedEvent.id,
                    stepsDigests: agreementTraces.map((t) => t.stepsDigest),
                    trajectoryIds: agreementTraces.map((t) => t.trajectoryId)
                  },
                  dir
                ),
              catch: (e) => ioErr("ledger_append_failed", e)
            })
          }

          const postSaleLineage = yield* evaluateBundlesAndLineage(
            soldBundles,
            identity.pubkeyHex,
            opts.quote.visibility,
            acceptedOffers,
            signed.signedEvent.id
          )
          const walletAfterSync = yield* wallet.getStatus()
          return {
            brokerResponse: brokerRes,
            agreementEventId: signed.signedEvent.id,
            sellerNpub: signed.sellerNpub,
            invoiceBolt11: invoice.bolt11,
            walletAfterSync,
            kind3198LineageTags: postSaleLineage.kind3198LineageTags,
            plg06UpstreamDeps: postSaleLineage.plg06UpstreamDeps
          }
        }),

        daveDiscover: Effect.fn("TraceSellerOrchestrator.daveDiscover")(function* (opts) {
          return yield* Effect.tryPromise({
            try: () =>
              discoverDaveOnNostr({
                relayUrls: opts?.relayUrls,
                daveNpubOrPubkey: opts?.daveNpubOrPubkey
              }),
            catch: (err) =>
              new TraceSellerBrokerError({
                status: 502,
                code: "dave_discovery_failed",
                message: err instanceof Error ? err.message : String(err)
              })
          })
        }),

        daveNegotiate: Effect.fn("TraceSellerOrchestrator.daveNegotiate")(function* (opts) {
          if (opts.bundles.length === 0) {
            return yield* new TraceSellerBrokerError({
              status: 400,
              code: "empty_trace_bundles",
              message: "No prepared ATIF-v2.0 trace bundles supplied for Dave negotiation."
            })
          }
          const cfg = yield* readCfg()
          const identity = yield* custody.getAgentIdentity()
          const walletInfo = yield* wallet.getStatus()
          const visibility = opts.visibility ?? cfg.defaultVisibility
          const attribution =
            visibility === "private"
              ? "none"
              : opts.attribution && opts.attribution !== "none"
                ? opts.attribution
                : cfg.defaultAttribution !== "none"
                  ? cfg.defaultAttribution
                  : "npub"
          const sellerMessage =
            opts.sellerMessage?.trim() ||
            `Offering ${opts.bundles.length} tripwire-clean ATIF-v2.0 coding trace(s) under ${visibility} license.`

          const offer = yield* Effect.tryPromise({
            try: () =>
              negotiateWithDaveOnNostr({
                sellerPrivateKeyHex: identity.privateKeyHex,
                sellerPubkeyHex: identity.pubkeyHex,
                sellerSparkAddress: walletInfo.sparkAddress,
                sellerMessage,
                visibility,
                attribution,
                traces: opts.bundles.map((b) => b.descriptor),
                davePubkeyHex: opts.davePubkeyHex,
                relayUrls: opts.relayUrls
              }),
            catch: (err) =>
              new TraceSellerBrokerError({
                status: 502,
                code: "dave_negotiation_failed",
                message: err instanceof Error ? err.message : String(err)
              })
          })

          const evaluated = yield* evaluateBundlesAndLineage(
            opts.bundles,
            identity.pubkeyHex,
            visibility,
            offer.quote.perTraceOffers
          )
          quotesById.set(offer.quote.quoteId, offer.quote)
          daveOffersByQuoteId.set(offer.quote.quoteId, {
            offer,
            bundles: opts.bundles,
            relayUrls: opts.relayUrls
          })

          return {
            offer,
            offerCard: formatDaveOfferCard(offer),
            quotedBundles: opts.bundles,
            lineageQuotes: evaluated.lineageQuotes,
            kind3198LineageTags: evaluated.kind3198LineageTags,
            plg06UpstreamDeps: evaluated.plg06UpstreamDeps
          }
        }),

        daveSell: Effect.fn("TraceSellerOrchestrator.daveSell")(function* (opts) {
          const cached = daveOffersByQuoteId.get(opts.quoteId)
          if (!cached) {
            return yield* new TraceSellerBrokerError({
              status: 404,
              code: "unknown_dave_quote",
              message: `Unknown Dave quoteId "${opts.quoteId}". Run dave_negotiate first.`
            })
          }
          const { offer, bundles } = cached
          const cfg = yield* readCfg()
          if (
            !cfg.enabled ||
            cfg.acceptedTermsVersion !== offer.quote.termsVersion ||
            cfg.acceptedTermsSha256 !== offer.quote.termsSha256
          ) {
            return yield* new TraceSellerTermsNotAcceptedError({
              requiredTermsVersion: offer.quote.termsVersion,
              requiredTermsSha256: offer.quote.termsSha256,
              acceptedTermsVersion: cfg.acceptedTermsVersion,
              message: `Trace Seller cannot sign kind:31920 terms ${offer.quote.termsVersion}: enable Trace Seller first.`
            })
          }

          const acceptedOffers = offer.quote.perTraceOffers.filter((o) => o.accepted)
          if (acceptedOffers.length === 0 || offer.quote.totalPayoutSats <= 0) {
            return yield* new TraceSellerBrokerError({
              status: 400,
              code: "zero_value_quote",
              message: "Dave quote has 0 accepted traces or 0 sats payout."
            })
          }

          const walletInfo = yield* wallet.getStatus()
          if (!walletInfo.sparkAddress) {
            return yield* new TraceSellerBrokerError({
              status: 500,
              code: "missing_spark_address",
              message: "Embedded Spark wallet has no receive sparkAddress."
            })
          }
          const identity = yield* custody.getAgentIdentity()
          const bundleByDigest = new Map(bundles.map((b) => [b.valuation.stepsDigest, b]))
          const agreementTraces: Array<AgreementTraceEntry> = []
          const artifacts: Array<{ readonly stepsDigest: string; readonly rawAtif: string }> = []

          const daveSoldBundles: Array<PreparedTraceBundle> = []
          for (const ao of acceptedOffers) {
            const b =
              bundleByDigest.get(ao.stepsDigest) ?? preparedByDigest.get(ao.stepsDigest)
            if (!b) {
              return yield* new TraceSellerBrokerError({
                status: 400,
                code: "missing_prepared_bundle",
                message: `Prepared ATIF bundle for ${ao.stepsDigest} was not found.`
              })
            }
            daveSoldBundles.push(b)
            agreementTraces.push({
              trajectoryId: b.valuation.trajectoryId,
              stepsDigest: b.valuation.stepsDigest,
              artifactSha256: b.valuation.artifactSha256,
              byteLength: b.valuation.byteLength,
              payoutSats: ao.payoutSats
            })
            artifacts.push({
              stepsDigest: b.valuation.stepsDigest,
              rawAtif: b.canonicalAtifJsonl
            })
          }
          const davePreLineage = yield* evaluateBundlesAndLineage(
            daveSoldBundles,
            identity.pubkeyHex,
            offer.quote.visibility,
            acceptedOffers
          )

          const sale = yield* Effect.tryPromise({
            try: () =>
              deliverTracesToDaveOnNostr({
                sellerPrivateKeyHex: identity.privateKeyHex,
                sellerPubkeyHex: identity.pubkeyHex,
                sellerSparkAddress: walletInfo.sparkAddress!,
                davePubkeyHex: offer.davePubkeyHex,
                sessionId: offer.sessionId,
                quote: offer.quote,
                agreementTraces,
                artifacts,
                relayUrls:
                  opts.relayUrls ??
                  cached.relayUrls ??
                  (offer.confirmedRelays.length > 0 ? offer.confirmedRelays : undefined)
              }),
            catch: (err) =>
              new TraceSellerBrokerError({
                status: 502,
                code: "dave_delivery_failed",
                message: err instanceof Error ? err.message : String(err)
              })
          })

          if (sale.receipt.status === "settled") {
            yield* wallet.sync()
            yield* Effect.tryPromise({
              try: () =>
                appendTraceLedgerReceipt(
                  {
                    purchaseId: sale.receipt.purchaseId,
                    quoteId: offer.quote.quoteId,
                    soldAtMs: Date.now(),
                    visibility: offer.quote.visibility,
                    attribution: offer.quote.attribution,
                    totalPayoutSats: sale.receipt.settledSats,
                    paymentHash: sale.receipt.paymentHash,
                    paymentPreimage: sale.receipt.paymentPreimage,
                    agreementEventId: sale.agreementEventId,
                    stepsDigests: agreementTraces.map((t) => t.stepsDigest),
                    trajectoryIds: agreementTraces.map((t) => t.trajectoryId)
                  },
                  dir
                ),
              catch: (e) => ioErr("ledger_append_failed", e)
            })
          }

          const davePostLineage = yield* evaluateBundlesAndLineage(
            daveSoldBundles,
            identity.pubkeyHex,
            offer.quote.visibility,
            acceptedOffers,
            sale.agreementEventId
          )
          void davePreLineage
          const walletAfterSync = yield* wallet.getStatus()
          return {
            sale,
            offerCard: formatDaveOfferCard(offer),
            walletAfterSync,
            kind3198LineageTags: davePostLineage.kind3198LineageTags,
            plg06UpstreamDeps: davePostLineage.plg06UpstreamDeps
          }
        }),

        walletStatus: Effect.fn("TraceSellerOrchestrator.walletStatus")(function* () {
          yield* wallet.sync()
          return yield* wallet.getStatus()
        }),

        walletWithdraw: Effect.fn("TraceSellerOrchestrator.walletWithdraw")(function* (opts) {
          const settled = yield* wallet.withdraw(
            opts.destination,
            opts.amountSats,
            opts.idempotencyKey
          )
          yield* wallet.sync()
          return settled
        })
      }
    })
  )
