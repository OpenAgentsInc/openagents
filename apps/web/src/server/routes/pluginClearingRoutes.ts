/**
 * Stage 6 (`PLG-06`, `#14933`) — OpenAgents Gateway Dual-Rail Plugin Capability Clearing Routes
 * (`/api/v1/plugins/clearing/*`).
 *
 * Bridges buyer-facing integer `usd_micros` (`openagents.pay.usd-credit.v1` + `CreditLedgerService`)
 * to conservation-checked `NIP-X402` (`HTTP 402`), `openagents.capability.receipt.v1`, transitive
 * `openagents.executor.author-royalty.v1` + `openagents.capability.payout.v1` sweeps, and
 * encrypted `NIP-MKT v1` (`kind:3188` + `NIP-DS v2` `pay-to-decrypt`, rejecting frozen public `NIP-90`).
 */
import {
  AuthorRoyaltySweeper,
  AuthorRoyaltySweeperError,
  type AuthorPayoutSettlementDriver,
  type SweepSettledRoyaltiesResult
} from "@openagentsinc/agent/clearing/authorRoyaltySweeper.ts"
import {
  computeCapabilityLegSplit,
  type ComputedCapabilitySplit
} from "@openagentsinc/agent/clearing/capabilityReceipt.ts"
import {
  NipMktClearingError,
  NipMktSessionLedger,
  assertCommercialEventNotFrozenNip90,
  unlockPayToDecryptBundle
} from "@openagentsinc/agent/clearing/nipMktCodec.ts"
import {
  DEFAULT_PLUGIN_DEP_SHARE_BPS,
  DEFAULT_PLUGIN_PLATFORM_SHARE_BPS,
  PluginGymAdmissionError,
  PluginRoyaltyDagError,
  admitPsionicGymVerifiedPluginEffect,
  buildCapExplorerTransactionPayload,
  buildCapRefundExplorerPayload,
  buildUnifiedUpstreamRoyaltyNodes,
  emitAndPlanPluginCapabilitySettlementEffect,
  verifyCapX402Preimage,
  type CommunityPluginArtifactKind,
  type PluginRoyaltyDagLeg,
  type PluginRoyaltyDagNode,
  type PsionicGymAdmissionCertificate,
  type VerifiedX402ChallengeRecord,
  type Zct1MountedCartridgeSpec,
  type Ztr1TrunkPoolSpec
} from "@openagentsinc/agent/clearing/pluginRoyaltyDag.ts"
import {
  X402ClearingBroker,
  X402ClearingBrokerError,
  normalizeRequestDigestHex,
  type PluginClearingRegistration,
  type SettledX402CallRecord,
  type X402PaymentRailDriver
} from "@openagentsinc/agent/clearing/x402Broker.ts"
import { assertMcpWireJsonSafeEffect } from "@openagentsinc/agent/mcp/mcpWireGuard.ts"
import {
  SecretVault,
  scrubSecretsWithIntervals
} from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import { CoalesceApp, CoalescePage } from "@openagentsinc/coalesce/server"
import { formatUsdCredits } from "@openagentsinc/shared/credits.ts"
import {
  CapabilityPayoutNetworkSchema,
  ConservationViolationError,
  NonConvertibleXpError,
  PluginDependencyRefSchema,
  PluginPricingSpecSchema,
  PluginWireValidationError,
  formatUsdMicrosExact,
  isNonZeroLowerHex64,
  isValidPluginId,
  sha256HexJcs,
  validateNipMktEnvelopeV1,
  validatePluginPricingSpec,
  type CapabilityPayoutNetwork,
  type CapabilityReceiptOutcome,
  type NipAtifLineageV1,
  type NipEvalReceiptV2,
  type NipMktEnvelopeV1,
  type PluginDependencyRef,
  type PluginPricingSpec
} from "@openagentsinc/shared/plugin-vnext.ts"
import { redactProviderSecrets } from "@openagentsinc/shared/provider-security.ts"
import { Context, Effect, Layer, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  DEFAULT_PLUGIN_CONSOLE_PROPS,
  PluginConsolePropsSchema,
  renderPluginConsoleCoalesceView,
  type PluginConsoleEntry
} from "../../client/pages/PluginConsolePage.ts"
import { Auth, AuthError } from "../Auth.ts"
import { CreditLedgerService, type CreditLedgerServiceApi } from "../CreditLedgerService.ts"
import { pseudonymizeExplorerAccountKey } from "../explorer/explorerChannel1Hooks.ts"
import {
  ExplorerLedgerService,
  type ExplorerLedgerServiceApi
} from "../explorer/ExplorerLedgerService.ts"
import { resolveEffectiveBillingTarget } from "../resolveEffectiveBillingTarget.ts"
import { TeamProjectStore, type TeamProjectStoreApi } from "../TeamProjectStore.ts"
import {
  PLUGIN_CLEARING_ROUTE_AUTH_SPECS,
  PLUGIN_CLEARING_ROUTE_SPECS,
  declareRoute,
  type DeclaredRouteSpec
} from "./routeAuth.ts"

export { PLUGIN_CLEARING_ROUTE_SPECS }

export const PluginConsoleCoalescePage = CoalescePage.define({
  component: "PluginConsolePage",
  theme: "psionic",
  title: "OpenAgents Plugin Console",
  propsSchema: PluginConsolePropsSchema,
  render: renderPluginConsoleCoalesceView
})

const ROUTE_REGISTER_VERIFIED_PLUGIN: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/plugins/clearing/register",
  authScope: "authenticated",
  summary: "Register a Psionic-Gym-verified community plugin on the 70/20/10 clearing gateway"
}

const ROUTE_LIST_VERIFIED_PLUGINS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/tools/cap",
  authScope: "public",
  summary: "List Psionic-Gym-verified community plugins registered on the Tool Gateway"
}

const ROUTE_INVOKE_PLUGIN_CAP_SINGLE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/tools/cap/:pluginId",
  authScope: "authenticated",
  summary: "Invoke a verified community plugin with USD hold or NIP-X402 preimage and 70/20/10 DAG settlement"
}

const ROUTE_INVOKE_PLUGIN_CAP_NAMESPACED: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/v1/tools/cap/:namespace/:name",
  authScope: "authenticated",
  summary: "Invoke a namespaced verified community plugin with USD hold or NIP-X402 preimage and 70/20/10 DAG settlement"
}

const ROUTE_PLUGIN_CONSOLE_COALESCE: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/v1/plugins/console",
  authScope: "public",
  summary: "Render the React-free CoalescePage Plugin Console SSR and X-Coalesce JSON visit envelope"
}

export const PLUGIN_CLEARING_CAP_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_REGISTER_VERIFIED_PLUGIN,
  ROUTE_LIST_VERIFIED_PLUGINS,
  ROUTE_INVOKE_PLUGIN_CAP_SINGLE,
  ROUTE_INVOKE_PLUGIN_CAP_NAMESPACED,
  ROUTE_PLUGIN_CONSOLE_COALESCE
]

export const PLUGIN_CLEARING_ALL_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ...PLUGIN_CLEARING_ROUTE_SPECS,
  ...PLUGIN_CLEARING_CAP_ROUTE_SPECS
]

export class PluginClearingRouteError extends Schema.TaggedError<PluginClearingRouteError>()(
  "PluginClearingRouteError",
  {
    status: Schema.Number,
    code: Schema.String,
    message: Schema.String
  }
) {}

const QuoteCapabilityRequestSchema = Schema.Struct({
  pluginId: Schema.String,
  releaseDigest: Schema.String,
  authorPubkey: Schema.optional(Schema.String),
  pricing: PluginPricingSpecSchema,
  dependencies: Schema.optional(Schema.Array(PluginDependencyRefSchema))
})

const SettleX402RequestSchema = Schema.Struct({
  pluginId: Schema.String,
  releaseDigest: Schema.String,
  requestDigest: Schema.String,
  challengeHeader: Schema.String,
  quotedMsat: Schema.Number,
  quotedUsdMicros: Schema.Number,
  maxCallMsat: Schema.Number,
  maxTurnUsdMicros: Schema.Number,
  authorPubkey: Schema.optional(Schema.String),
  pricing: Schema.optional(PluginPricingSpecSchema),
  dependencies: Schema.optional(Schema.Array(PluginDependencyRefSchema))
})

const RefundX402RequestSchema = Schema.Struct({
  receiptId: Schema.String,
  outcome: Schema.optional(Schema.Literals(["refunded", "failed_before_answer"]))
})

const SweepRoyaltiesRequestSchema = Schema.Struct({
  network: Schema.optional(CapabilityPayoutNetworkSchema),
  periodId: Schema.optional(Schema.String),
  verdictDigest: Schema.optional(Schema.String),
  replayKeys: Schema.optional(
    Schema.Array(
      Schema.Struct({
        receiptsDigest: Schema.String,
        authorPubkey: Schema.String
      })
    )
  )
})

const NipMktEnvelopeRequestSchema = Schema.Struct({
  envelope: Schema.Unknown,
  unlockPreimageHex: Schema.optional(Schema.String),
  encryptedBundleBase64: Schema.optional(Schema.String)
})

export interface PluginClearingQuoteResponse {
  readonly pluginId: string
  readonly releaseDigest: string
  readonly usdMicros: number
  readonly formattedUsd: string
  readonly priceMsat: number
  readonly split: ComputedCapabilitySplit
}

export interface PluginClearingSettleResponse {
  readonly approved: boolean
  readonly usdMicros: number
  readonly formattedUsd: string
  readonly debitedUsdMicros: number
  readonly balanceAfterUsdMicros: number
  readonly paymentHeader?: string | undefined
  readonly receiptId?: string | undefined
  readonly receiptDigest?: string | undefined
  readonly receiptJcs?: string | undefined
  readonly receipt?: SettledX402CallRecord["receiptEnvelope"]["receipt"] | undefined
  readonly reason?: string | undefined
}

export interface PluginClearingRefundResponse {
  readonly receiptId: string
  readonly outcome: "refunded" | "failed_before_answer"
  readonly usdMicros: number
  readonly refundedUsdMicros: number
  readonly debitedUsdMicros: number
  readonly formattedRefundUsd: string
  readonly balanceAfterUsdMicros: number
  readonly buyerRefundMsat: number
  readonly receiptDigest: string
  readonly receiptJcs: string
  readonly receipt: SettledX402CallRecord["receiptEnvelope"]["receipt"]
}

export interface VerifiedGatewayPluginExecutionResult {
  readonly outcome?: CapabilityReceiptOutcome | undefined
  readonly output?: unknown | undefined
  readonly error?: string | undefined
}

export type VerifiedGatewayPluginHandler = (ctx: {
  readonly pluginId: string
  readonly accountId: string
  readonly requestDigest: string
  readonly payload: unknown
}) => Effect.Effect<VerifiedGatewayPluginExecutionResult, unknown>

export interface RegisterVerifiedGatewayPluginInput {
  readonly pluginId: string
  readonly displayName?: string | undefined
  readonly summary?: string | undefined
  readonly releaseDigest: string
  readonly authorPubkey: string
  readonly artifactKind?: CommunityPluginArtifactKind | undefined
  readonly pricing: PluginPricingSpec
  readonly evalReceipts: ReadonlyArray<NipEvalReceiptV2>
  readonly dependencies?: ReadonlyArray<PluginDependencyRef> | undefined
  readonly zct1Cartridges?: ReadonlyArray<Zct1MountedCartridgeSpec> | undefined
  readonly ztr1TrunkPools?: ReadonlyArray<Ztr1TrunkPoolSpec> | undefined
  readonly atifLineages?:
    | ReadonlyArray<NipAtifLineageV1 | { readonly lineage: NipAtifLineageV1; readonly weightBps: number }>
    | undefined
  readonly upstreamGraph?:
    | ReadonlyMap<string, ReadonlyArray<PluginRoyaltyDagNode | PluginDependencyRef>>
    | Readonly<Record<string, ReadonlyArray<PluginRoyaltyDagNode | PluginDependencyRef>>>
    | undefined
  readonly quarantined?: boolean | undefined
  readonly handler?: VerifiedGatewayPluginHandler | undefined
}

export interface InvokeVerifiedPluginCapabilityInput {
  readonly pluginId: string
  readonly payload?: unknown | undefined
  readonly requestDigest?: string | undefined
  readonly paymentHeader?: string | undefined
  readonly paymentPreimageHex?: string | undefined
  readonly simulateOutcome?: CapabilityReceiptOutcome | undefined
  readonly secretValuesToScrub?: ReadonlyArray<string> | undefined
  readonly autoSweep?: boolean | undefined
  readonly requestedTeamId?: string | null | undefined
  readonly email?: string | undefined
  readonly organizationId?: string | undefined
}

export interface InvokeVerifiedPluginCapabilityResponse {
  readonly ok: boolean
  readonly pluginId: string
  readonly outcome: CapabilityReceiptOutcome
  readonly output: unknown
  readonly redactedSecretCount: number
  readonly debitedUsdMicros: number
  readonly refundedUsdMicros: number
  readonly formattedDebitedUsd: string
  readonly balanceAfterUsdMicros: number
  readonly receiptId: string
  readonly receiptDigest: string
  readonly receiptJcs: string
  readonly receipt: SettledX402CallRecord["receiptEnvelope"]["receipt"]
  readonly dagLegs: ReadonlyArray<PluginRoyaltyDagLeg>
  readonly maxHopObserved: number
  readonly sweep: {
    readonly entries: SweepSettledRoyaltiesResult["entries"]
    readonly heldSubSatoshiMsatByAuthor: Readonly<Record<string, number>>
  }
}

export interface PluginClearingServiceOptions {
  readonly defaultAccountBalanceUsdMicros?: number | undefined
  readonly monthlyCapUsdMicros?: number | undefined
  readonly railDriver?: X402PaymentRailDriver | undefined
  readonly settlementDriver?: AuthorPayoutSettlementDriver | undefined
  readonly dependencyGraph?: ReadonlyMap<string, ReadonlyArray<PluginDependencyRef>> | undefined
  readonly nowSeconds?: (() => number) | undefined
  readonly creditLedger?: CreditLedgerServiceApi | undefined
  readonly explorerLedger?: ExplorerLedgerServiceApi | undefined
  readonly teamProjectStore?: TeamProjectStoreApi | undefined
  readonly allowTestSimulateOutcome?: boolean | undefined
}

export interface PluginClearingServiceApi {
  readonly allowTestSimulateOutcome?: boolean | undefined
  readonly registerSettledX402Challenge?: (record: VerifiedX402ChallengeRecord) => void
  readonly registerVerifiedGatewayPlugin: (
    input: RegisterVerifiedGatewayPluginInput
  ) => Effect.Effect<PsionicGymAdmissionCertificate, PluginClearingRouteError>
  readonly listVerifiedGatewayPlugins: () => Effect.Effect<ReadonlyArray<PluginConsoleEntry>>
  readonly invokeVerifiedPluginCapability: (
    accountId: string,
    input: InvokeVerifiedPluginCapabilityInput
  ) => Effect.Effect<InvokeVerifiedPluginCapabilityResponse, PluginClearingRouteError>
  readonly registerPluginForAccount: (
    accountId: string,
    registration: PluginClearingRegistration
  ) => Effect.Effect<void, PluginClearingRouteError>
  readonly quoteCapability: (
    accountId: string,
    input: {
      readonly pluginId: string
      readonly releaseDigest: string
      readonly authorPubkey?: string | undefined
      readonly pricing: PluginPricingSpec
      readonly dependencies?: ReadonlyArray<PluginDependencyRef> | undefined
    }
  ) => Effect.Effect<PluginClearingQuoteResponse, PluginClearingRouteError>
  readonly settleX402: (
    accountId: string,
    input: Schema.Schema.Type<typeof SettleX402RequestSchema>
  ) => Effect.Effect<PluginClearingSettleResponse, PluginClearingRouteError>
  readonly refundX402: (
    accountId: string,
    receiptId: string,
    outcome: "refunded" | "failed_before_answer"
  ) => Effect.Effect<PluginClearingRefundResponse, PluginClearingRouteError>
  readonly getReceipt: (
    accountId: string,
    receiptId: string
  ) => Effect.Effect<
    {
      readonly receiptId: string
      readonly usdMicros: number
      readonly debitedUsdMicros: number
      readonly refundedUsdMicros: number
      readonly formattedUsd: string
      readonly buyerRefundMsat: number
      readonly receiptDigest: string
      readonly receiptJcs: string
      readonly receipt: SettledX402CallRecord["receiptEnvelope"]["receipt"]
    },
    PluginClearingRouteError
  >
  readonly sweepRoyalties: (
    input: {
      readonly network?: CapabilityPayoutNetwork | undefined
      readonly periodId?: string | undefined
      readonly verdictDigest?: string | undefined
      readonly replayKeys?:
        | ReadonlyArray<{ readonly receiptsDigest: string; readonly authorPubkey: string }>
        | undefined
    }
  ) => Effect.Effect<SweepSettledRoyaltiesResult, PluginClearingRouteError>
  readonly handleNipMktEnvelope: (input: {
    readonly envelope: unknown
    readonly unlockPreimageHex?: string | undefined
    readonly encryptedBundleBase64?: string | undefined
  }) => Effect.Effect<
    {
      readonly envelope: NipMktEnvelopeV1
      readonly recordDigest: string
      readonly seq: number
      readonly unlockedPlaintextUtf8: string | null
    },
    PluginClearingRouteError
  >
}

export class PluginClearingService extends Context.Service<
  PluginClearingService,
  PluginClearingServiceApi
>()("openagents/PluginClearingService") {
  static readonly makeMemory = (
    options: PluginClearingServiceOptions = {}
  ): PluginClearingServiceApi => {
    const sharedSweeper = new AuthorRoyaltySweeper({
      ...(options.settlementDriver ? { settlementDriver: options.settlementDriver } : {})
    })
    const mktLedger = new NipMktSessionLedger()
    const brokersByAccount = new Map<string, X402ClearingBroker>()
    const verifiedGatewayPlugins = new Map<
      string,
      RegisterVerifiedGatewayPluginInput & {
        readonly certificate: PsionicGymAdmissionCertificate
        readonly normalizedGraph: ReadonlyMap<string, ReadonlyArray<PluginRoyaltyDagNode | PluginDependencyRef>>
      }
    >()
    const defaultBalance = options.defaultAccountBalanceUsdMicros ?? 10_000_000
    const issuedX402Challenges = new Map<string, VerifiedX402ChallengeRecord>()
    const spentX402PaymentHashes = new Set<string>()
    const putIssuedChallenge = (rec: VerifiedX402ChallengeRecord): void => {
      if (issuedX402Challenges.size >= 2_048) {
        const oldest = issuedX402Challenges.keys().next().value
        if (oldest !== undefined) issuedX402Challenges.delete(oldest)
      }
      issuedX402Challenges.set(rec.paymentHash.trim().toLowerCase(), rec)
    }

    const getOrCreateBrokerEffect = (accountId: string): Effect.Effect<X402ClearingBroker> =>
      Effect.gen(function* () {
        const existing = brokersByAccount.get(accountId)
        if (existing) return existing
        let seedBalance = defaultBalance
        if (options.creditLedger) {
          const summary = yield* options.creditLedger
            .getAccountSummary(accountId)
            .pipe(Effect.orElseSucceed(() => null))
          if (summary && summary.balanceUsdMicros > 0) {
            seedBalance = summary.balanceUsdMicros
          }
        }
        const created = new X402ClearingBroker({
          mode: "pro",
          workKind: "sandbox",
          initialBalanceUsdMicros: seedBalance,
          monthlyCapUsdMicros: options.monthlyCapUsdMicros ?? 0,
          railDriver: options.railDriver,
          royaltySweeper: sharedSweeper,
          dependencyGraph: options.dependencyGraph,
          nowSeconds: options.nowSeconds
        })
        brokersByAccount.set(accountId, created)
        return created
      })

    return {
      allowTestSimulateOutcome: options.allowTestSimulateOutcome === true,
      registerSettledX402Challenge: putIssuedChallenge,
      registerVerifiedGatewayPlugin: (input) =>
        Effect.gen(function* () {
          const certificate = yield* admitPsionicGymVerifiedPluginEffect({
            pluginId: input.pluginId,
            releaseDigest: input.releaseDigest,
            authorPubkey: input.authorPubkey,
            artifactKind: input.artifactKind,
            evalReceipts: input.evalReceipts,
            quarantined: input.quarantined
          }).pipe(Effect.mapError(mapDomainToRouteError))

          const normalizedGraph = new Map<string, ReadonlyArray<PluginRoyaltyDagNode | PluginDependencyRef>>()
          if (input.upstreamGraph instanceof Map) {
            for (const [k, v] of input.upstreamGraph.entries()) {
              normalizedGraph.set(k.trim().toLowerCase(), v)
            }
          } else if (input.upstreamGraph) {
            for (const [k, v] of Object.entries(input.upstreamGraph)) {
              normalizedGraph.set(k.trim().toLowerCase(), v)
            }
          }

          if (!input.pricing || typeof input.pricing !== "object") {
            return yield* new PluginClearingRouteError({
              status: 400,
              code: "missing_pricing",
              message: "Verified plugin registration requires a valid pricing specification."
            })
          }
          const validatedPricing = yield* Effect.try({
            try: () => {
              const p = validatePluginPricingSpec(input.pricing, "openagents.plugin.register.v1")
              buildUnifiedUpstreamRoyaltyNodes({
                dependencies: input.dependencies,
                zct1Cartridges: input.zct1Cartridges,
                ztr1TrunkPools: input.ztr1TrunkPools,
                atifLineages: input.atifLineages
              })
              return p
            },
            catch: (err) => mapDomainToRouteError(err)
          })
          verifiedGatewayPlugins.set(certificate.pluginId, {
            ...input,
            pricing: validatedPricing,
            pluginId: certificate.pluginId,
            releaseDigest: certificate.releaseDigest,
            authorPubkey: certificate.authorPubkey,
            certificate,
            normalizedGraph
          })
          return certificate
        }),

      listVerifiedGatewayPlugins: () =>
        Effect.sync(() => {
          const out: Array<PluginConsoleEntry> = [...DEFAULT_PLUGIN_CONSOLE_PROPS.plugins]
          const seen = new Set(out.map((e) => e.pluginId))
          for (const reg of verifiedGatewayPlugins.values()) {
            const entry: PluginConsoleEntry = {
              pluginId: reg.pluginId,
              displayName: reg.displayName?.trim() || reg.pluginId,
              formattedPriceUsd: formatUsdMicrosExact(reg.pricing.priceUsdMicros),
              installed: true,
              verifiedLiftLabel: "Gym passed",
              summary: reg.summary?.trim() || "Verified community tool on OpenAgents Gateway.",
              endpointPath: `/api/v1/tools/cap/${reg.pluginId}`
            }
            if (seen.has(reg.pluginId)) {
              const idx = out.findIndex((x) => x.pluginId === reg.pluginId)
              if (idx >= 0) out[idx] = entry
            } else {
              out.push(entry)
              seen.add(reg.pluginId)
            }
          }
          return out
        }),

      invokeVerifiedPluginCapability: (accountId, input) =>
        Effect.gen(function* () {
          const cleanId = input.pluginId.trim().toLowerCase()
          const reg = verifiedGatewayPlugins.get(cleanId)
          if (!reg) {
            return yield* new PluginClearingRouteError({
              status: 404,
              code: "plugin_not_registered",
              message: `Verified plugin "${cleanId}" is not registered on /api/v1/tools/cap.`
            })
          }

          const nowSec = options.nowSeconds ? options.nowSeconds() : Math.max(1, Math.floor(Date.now() / 1_000))
          const nowMs = nowSec * 1_000
          const reqDigest = normalizeRequestDigestHex(
            input.requestDigest ?? sha256HexJcs({ pluginId: cleanId, payload: input.payload ?? null })
          )
          const priceMsat = reg.pricing.mode === "free" ? 0 : reg.pricing.priceMsat
          const priceUsdMicros = reg.pricing.mode === "free" ? 0 : reg.pricing.priceUsdMicros

          const targetRes = yield* resolveEffectiveBillingTarget({
            accountId,
            email: input.email,
            organizationId: input.organizationId,
            requestedTeamId: input.requestedTeamId,
            teamProjectStore: options.teamProjectStore ?? null,
            creditLedger: options.creditLedger ?? null
          })
          if (!targetRes.ok) {
            return yield* new PluginClearingRouteError({
              status: targetRes.status,
              code: "team_access_denied",
              message: targetRes.error
            })
          }
          const billingAccountId = targetRes.billingAccountId

          let paymentHash = sha256HexJcs({
            domain: "openagents.cap.payment-hash.v1",
            pluginId: cleanId,
            releaseDigest: reg.releaseDigest,
            requestDigest: reqDigest,
            accountId: billingAccountId
          })
          let settledViaX402Preimage = false
          let heldUsdMicros = 0
          let balanceAfterHold = targetRes.summary?.balanceUsdMicros ?? defaultBalance

          if (input.paymentPreimageHex || input.paymentHeader) {
            if (spentX402PaymentHashes.size >= 4_096) {
              const firstSpent = spentX402PaymentHashes.values().next().value
              if (firstSpent !== undefined) spentX402PaymentHashes.delete(firstSpent)
            }
            const verifiedPre = verifyCapX402Preimage({
              pluginId: cleanId,
              releaseDigest: reg.releaseDigest,
              requestDigest: reqDigest,
              requiredMsat: priceMsat,
              paymentHeader: input.paymentHeader,
              paymentPreimageHex: input.paymentPreimageHex,
              issuedChallenges: issuedX402Challenges,
              spentPaymentHashes: spentX402PaymentHashes
            })
            if (!verifiedPre.ok) {
              return yield* new PluginClearingRouteError({
                status: verifiedPre.code === "payment_preimage_replayed" ? 409 : 402,
                code: verifiedPre.code ?? "invalid_payment_preimage",
                message: verifiedPre.message
              })
            }
            paymentHash = verifiedPre.paymentHash
            settledViaX402Preimage = true
          } else if (priceUsdMicros > 0 && options.creditLedger) {
            const holdRes = yield* options.creditLedger.deduct({
              accountId: billingAccountId,
              amountMicros: priceUsdMicros,
              reason: `plugin_cap_hold:${cleanId}`,
              idempotencyKey: `cap_hold:${cleanId}:${reqDigest}:${billingAccountId}`,
              directPluginSplit: true,
              revenueKind: "plugin_x402_direct",
              nowMs
            })
            if (!holdRes.ok || holdRes.alreadyDeducted || holdRes.deductedMicros < priceUsdMicros) {
              return yield* new PluginClearingRouteError({
                status: holdRes.alreadyDeducted ? 409 : (holdRes.status ?? 402),
                code: holdRes.alreadyDeducted
                  ? "duplicate_plugin_hold"
                  : (holdRes.code ?? "insufficient_usd_credits"),
                message: holdRes.message ?? "Insufficient USD credits for paid plugin call."
              })
            }
            heldUsdMicros = holdRes.deductedMicros
            balanceAfterHold = holdRes.balanceUsdMicros
          } else if (priceUsdMicros > 0) {
            heldUsdMicros = priceUsdMicros
            balanceAfterHold = Math.max(0, defaultBalance - priceUsdMicros)
          }

          let outcome: CapabilityReceiptOutcome = input.simulateOutcome ?? "served"
          let rawOutput: unknown = { ok: true, pluginId: cleanId, echoedPayload: input.payload ?? null }
          if (outcome === "served" && reg.handler) {
            const execExit = yield* reg
              .handler({
                pluginId: cleanId,
                accountId: billingAccountId,
                requestDigest: reqDigest,
                payload: input.payload ?? {}
              })
              .pipe(Effect.result)
            if (execExit._tag === "Failure") {
              outcome = "failed_before_answer"
              rawOutput = { error: "Upstream plugin execution failed before answer." }
            } else {
              outcome = execExit.success.outcome ?? "served"
              rawOutput = execExit.success.output ?? { ok: outcome === "served" }
            }
          }

          const vault = new SecretVault()
          for (let i = 0; i < (input.secretValuesToScrub ?? []).length; i += 1) {
            const secret = input.secretValuesToScrub![i]?.trim()
            if (secret && secret.length >= 6) {
              vault.register(`CONN_SECRET_${i}`, secret)
            }
          }
          const serializedOut = JSON.stringify(rawOutput ?? null)
          const vaultScrubbed = scrubSecretsWithIntervals(serializedOut, { vault })
          const scrubbedJson = redactProviderSecrets(vaultScrubbed.text)
          const safeOutput: unknown = JSON.parse(scrubbedJson)

          const planned = yield* emitAndPlanPluginCapabilitySettlementEffect({
            pluginId: cleanId,
            releaseDigest: reg.releaseDigest,
            authorPubkey: reg.authorPubkey,
            paymentHash,
            priceMsat: Math.max(1, priceMsat),
            pricing: {
              depShareBps: reg.pricing.depShareBps ?? DEFAULT_PLUGIN_DEP_SHARE_BPS,
              platformShareBps: reg.pricing.platformShareBps ?? DEFAULT_PLUGIN_PLATFORM_SHARE_BPS
            },
            dependencies: reg.dependencies,
            zct1Cartridges: reg.zct1Cartridges,
            ztr1TrunkPools: reg.ztr1TrunkPools,
            atifLineages: reg.atifLineages,
            upstreamGraph: reg.normalizedGraph,
            outcome,
            settledAt: nowSec,
            requestDigest: reqDigest
          }).pipe(Effect.mapError(mapDomainToRouteError))

          const rcpt = planned.receiptEnvelope.receipt
          let finalBalanceUsdMicros = balanceAfterHold
          let debitedUsdMicros = 0
          let refundedUsdMicros = 0

          if (outcome !== "served") {
            if (heldUsdMicros > 0 && options.creditLedger?.grantCredits) {
              const grantRes = yield* options.creditLedger.grantCredits({
                accountId: billingAccountId,
                grantId: `cap_refund:${rcpt.receipt_id}`,
                amountMicros: heldUsdMicros,
                expiresAtMs: nowMs + 365 * 86_400_000,
                grantType: "plugin_cap_refund",
                reason: `plugin_cap_${outcome}:${cleanId}`,
                nowMs
              })
              finalBalanceUsdMicros = grantRes.status.balanceUsdMicros
              refundedUsdMicros = heldUsdMicros
            } else if (heldUsdMicros > 0) {
              finalBalanceUsdMicros = balanceAfterHold + heldUsdMicros
              refundedUsdMicros = heldUsdMicros
            }
            return {
              ok: false,
              pluginId: cleanId,
              outcome,
              output: safeOutput,
              redactedSecretCount: vaultScrubbed.redactedCount,
              debitedUsdMicros: 0,
              refundedUsdMicros,
              formattedDebitedUsd: formatUsdMicrosExact(0),
              balanceAfterUsdMicros: finalBalanceUsdMicros,
              receiptId: rcpt.receipt_id,
              receiptDigest: planned.receiptEnvelope.receiptDigest,
              receiptJcs: planned.receiptEnvelope.jcs,
              receipt: rcpt,
              dagLegs: [],
              maxHopObserved: 0,
              sweep: { entries: [], heldSubSatoshiMsatByAuthor: {} }
            }
          }

          debitedUsdMicros = settledViaX402Preimage ? 0 : heldUsdMicros
          sharedSweeper.accruePlannedReceiptAllocations({
            receipt: rcpt,
            msatByAuthorPubkey: planned.dagPlan.msatByAuthorPubkey
          })

          if (options.explorerLedger) {
            const buyerActor = pseudonymizeExplorerAccountKey(billingAccountId)
            for (const [pub, allocMsat] of planned.dagPlan.msatByAuthorPubkey.entries()) {
              if (allocMsat > 0) {
                yield* options.explorerLedger.accrueRoyaltyMsat({
                  authorPubkey: pub,
                  deltaMsat: allocMsat,
                  receiptId: rcpt.receipt_id,
                  nowMs
                })
              }
            }
            yield* options.explorerLedger
              .recordTransaction(
                buildCapExplorerTransactionPayload({
                  pluginId: cleanId,
                  buyerActor,
                  receipt: rcpt,
                  msatByAuthorPubkey: planned.dagPlan.msatByAuthorPubkey,
                  debitedUsdMicros,
                  nowMs
                }),
                {
                  ingestionSource: "channel1_plugin_clearing",
                  ownerAccountId: billingAccountId,
                  isGatewayAcid: true,
                  nowMs
                }
              )
              .pipe(Effect.orElseSucceed(() => null))
          }

          let sweepEntries: SweepSettledRoyaltiesResult["entries"] = []
          const heldRecord: Record<string, number> = {}
          if (input.autoSweep !== false) {
            const swept = yield* sharedSweeper
              .sweepSettledRoyaltiesEffect({
                network: "bitcoin",
                settlementDriver: options.settlementDriver
              })
              .pipe(Effect.mapError(mapDomainToRouteError))
            sweepEntries = swept.entries
            for (const [pub, held] of swept.heldSubSatoshiMsatByAuthor.entries()) {
              heldRecord[pub] = held
            }
            if (options.explorerLedger) {
              for (const entry of swept.entries) {
                const commitment = entry.capabilityPayout.settlement_commitment.trim()
                if (!entry.capabilityPayout.real_bitcoin_moved || commitment.length === 0) continue
                yield* options.explorerLedger
                  .recordRoyaltySweep({
                    authorPubkey: entry.authorPubkey,
                    sweptSats: entry.amountSat,
                    heldAfterMsat: entry.heldAfterMsat,
                    receiptsDigest: entry.receiptsDigest,
                    sparkTransferId: commitment,
                    nowMs
                  })
                  .pipe(Effect.orElseSucceed(() => null))
              }
            }
          } else {
            for (const [pub, held] of sharedSweeper.getAllHeldMsatByAuthor().entries()) {
              heldRecord[pub] = held
            }
          }

          return {
            ok: true,
            pluginId: cleanId,
            outcome: "served",
            output: safeOutput,
            redactedSecretCount: vaultScrubbed.redactedCount,
            debitedUsdMicros,
            refundedUsdMicros: 0,
            formattedDebitedUsd: formatUsdMicrosExact(debitedUsdMicros),
            balanceAfterUsdMicros: finalBalanceUsdMicros,
            receiptId: rcpt.receipt_id,
            receiptDigest: planned.receiptEnvelope.receiptDigest,
            receiptJcs: planned.receiptEnvelope.jcs,
            receipt: rcpt,
            dagLegs: planned.dagPlan.legs,
            maxHopObserved: planned.dagPlan.maxHopObserved,
            sweep: {
              entries: sweepEntries,
              heldSubSatoshiMsatByAuthor: heldRecord
            }
          }
        }),

      registerPluginForAccount: (accountId, registration) =>
        Effect.gen(function* () {
          const broker = yield* getOrCreateBrokerEffect(accountId)
          yield* Effect.try({
            try: () => broker.registerPlugin(registration),
            catch: (err) => mapDomainToRouteError(err)
          })
        }),

      quoteCapability: (accountId, input) =>
        Effect.gen(function* () {
          const cleanId = input.pluginId.trim().toLowerCase()
          const cleanDigest = input.releaseDigest.trim().toLowerCase()
          if (!isValidPluginId(cleanId) || !isNonZeroLowerHex64(cleanDigest)) {
            return yield* new PluginClearingRouteError({
              status: 400,
              code: "invalid_plugin_or_digest",
              message: "pluginId (<namespace>/<name>) and 64-hex releaseDigest are required."
            })
          }
          const broker = yield* getOrCreateBrokerEffect(accountId)
          if (input.authorPubkey && isNonZeroLowerHex64(input.authorPubkey.toLowerCase())) {
            yield* Effect.try({
              try: () =>
                broker.registerPlugin({
                  pluginId: cleanId,
                  releaseDigest: cleanDigest,
                  authorPubkey: input.authorPubkey!.toLowerCase(),
                  pricing: input.pricing,
                  dependencies: input.dependencies
                }),
              catch: (err) => mapDomainToRouteError(err)
            })
          }

          if (input.pricing.mode === "free" || input.pricing.priceMsat === 0) {
            return {
              pluginId: cleanId,
              releaseDigest: cleanDigest,
              usdMicros: 0,
              formattedUsd: formatUsdMicrosExact(0),
              priceMsat: 0,
              split: {
                priceMsat: 0,
                authorMsat: 0,
                depMsat: 0,
                platformMsat: 0,
                buyerRefundMsat: 0,
                depAuthorPubkey: ""
              }
            }
          }

          const split = yield* Effect.try({
            try: () =>
              computeCapabilityLegSplit({
                priceMsat: input.pricing.priceMsat,
                depShareBps: input.pricing.depShareBps,
                platformShareBps: input.pricing.platformShareBps,
                dependencies: input.dependencies ?? [],
                outcome: "served"
              }),
            catch: (err) => mapDomainToRouteError(err)
          })

          return {
            pluginId: cleanId,
            releaseDigest: cleanDigest,
            usdMicros: input.pricing.priceUsdMicros,
            formattedUsd: formatUsdMicrosExact(input.pricing.priceUsdMicros),
            priceMsat: input.pricing.priceMsat,
            split
          }
        }),

      settleX402: (accountId, input) =>
        Effect.gen(function* () {
          const broker = yield* getOrCreateBrokerEffect(accountId)
          if (input.pricing && input.authorPubkey) {
            yield* Effect.try({
              try: () =>
                broker.registerPlugin({
                  pluginId: input.pluginId,
                  releaseDigest: input.releaseDigest,
                  authorPubkey: input.authorPubkey!,
                  pricing: input.pricing!,
                  dependencies: input.dependencies
                }),
              catch: (err) => mapDomainToRouteError(err)
            })
          }

          const settled = yield* broker
            .settleX402ChallengeEffect({
              pluginId: input.pluginId,
              releaseDigest: input.releaseDigest,
              requestDigest: input.requestDigest,
              challengeHeader: input.challengeHeader,
              quotedMsat: input.quotedMsat,
              quotedUsdMicros: input.quotedUsdMicros,
              maxCallMsat: input.maxCallMsat,
              maxTurnUsdMicros: input.maxTurnUsdMicros
            })
            .pipe(Effect.mapError((err) => mapDomainToRouteError(err)))

          if (settled.approved && settled.debitedUsdMicros > 0 && options.creditLedger) {
            yield* options.creditLedger
              .deduct({
                accountId,
                amountMicros: settled.debitedUsdMicros,
                reason: `plugin_x402:${input.pluginId}`,
                directPluginSplit: true,
                revenueKind: "plugin_x402_direct",
                ...(settled.receiptId ? { idempotencyKey: settled.receiptId } : {})
              })
              .pipe(Effect.orElseSucceed(() => null))
          }

          const record = settled.receiptId ? broker.getRecordByReceiptId(settled.receiptId) : undefined
          if (settled.approved && record !== undefined) {
            const rcpt = record.receiptEnvelope.receipt
            putIssuedChallenge({
              paymentHash: rcpt.payment_hash,
              pluginId: record.pluginId,
              releaseDigest: rcpt.release_digest,
              ...(input.requestDigest ? { requestDigest: input.requestDigest } : {}),
              quotedMsat: rcpt.price_msat,
              settled: true
            })
          }
          if (settled.approved && record !== undefined && options.explorerLedger) {
            const rcpt = record.receiptEnvelope.receipt
            const pluginId = record.pluginId
            const nowMs = rcpt.settled_at * 1000
            const buyerActor = pseudonymizeExplorerAccountKey(accountId)
            const msatByAuthor = new Map<string, number>()
            if (rcpt.author_msat > 0) {
              msatByAuthor.set(rcpt.author_pubkey, rcpt.author_msat)
              yield* options.explorerLedger.accrueRoyaltyMsat({
                authorPubkey: rcpt.author_pubkey,
                deltaMsat: rcpt.author_msat,
                receiptId: rcpt.receipt_id,
                nowMs
              })
            }
            if (rcpt.dep_msat > 0 && rcpt.dep_author_pubkey) {
              msatByAuthor.set(
                rcpt.dep_author_pubkey,
                (msatByAuthor.get(rcpt.dep_author_pubkey) ?? 0) + rcpt.dep_msat
              )
              yield* options.explorerLedger.accrueRoyaltyMsat({
                authorPubkey: rcpt.dep_author_pubkey,
                deltaMsat: rcpt.dep_msat,
                receiptId: rcpt.receipt_id,
                nowMs
              })
            }
            yield* options.explorerLedger
              .recordTransaction(
                buildCapExplorerTransactionPayload({
                  pluginId,
                  buyerActor,
                  receipt: rcpt,
                  msatByAuthorPubkey: msatByAuthor,
                  debitedUsdMicros: settled.debitedUsdMicros,
                  nowMs
                }),
                {
                  ingestionSource: "channel1_plugin_clearing",
                  ownerAccountId: accountId,
                  isGatewayAcid: true,
                  nowMs
                }
              )
              .pipe(Effect.orElseSucceed(() => null))
          }
          const balanceAfter = broker.getUsdCreditState().balance_usd_micros

          return {
            approved: settled.approved,
            usdMicros: settled.debitedUsdMicros,
            formattedUsd: formatUsdMicrosExact(settled.debitedUsdMicros),
            debitedUsdMicros: settled.debitedUsdMicros,
            balanceAfterUsdMicros: balanceAfter,
            ...(settled.paymentHeader !== undefined ? { paymentHeader: settled.paymentHeader } : {}),
            ...(settled.receiptId !== undefined ? { receiptId: settled.receiptId } : {}),
            ...(record !== undefined
              ? {
                  receiptDigest: record.receiptEnvelope.receiptDigest,
                  receiptJcs: record.receiptEnvelope.jcs,
                  receipt: record.receiptEnvelope.receipt
                }
              : {}),
            ...(settled.reason !== undefined ? { reason: settled.reason } : {})
          }
        }),

      refundX402: (accountId, receiptId, outcome) =>
        Effect.gen(function* () {
          const broker = yield* getOrCreateBrokerEffect(accountId)
          const refunded = yield* broker
            .refundOrFailCallEffect(receiptId, outcome)
            .pipe(Effect.mapError((err) => mapDomainToRouteError(err)))

          if (refunded.refundedUsdMicros > 0 && options.creditLedger?.grantCredits) {
            const nowMs = Date.now()
            yield* options.creditLedger
              .grantCredits({
                accountId,
                grantId: `refund_${refunded.receiptEnvelope.receipt.receipt_id}`,
                amountMicros: refunded.refundedUsdMicros,
                expiresAtMs: nowMs + 365 * 86_400_000,
                grantType: "plugin_x402_refund",
                reason: `plugin_x402_${outcome}`,
                nowMs
              })
              .pipe(Effect.orElseSucceed(() => null))
          }

          const buyerRefundMsat = refunded.receiptEnvelope.buyerRefundMsat
          if (options.explorerLedger && buyerRefundMsat > 0) {
            const nowMs = Date.now()
            yield* options.explorerLedger
              .recordTransaction(
                buildCapRefundExplorerPayload({
                  pluginId: refunded.pluginId,
                  buyerActor: pseudonymizeExplorerAccountKey(accountId),
                  receiptId: refunded.receiptEnvelope.receipt.receipt_id,
                  outcome,
                  buyerRefundMsat,
                  refundedUsdMicros: refunded.refundedUsdMicros,
                  nowMs
                }),
                {
                  ingestionSource: "channel1_plugin_clearing_refund",
                  ownerAccountId: accountId,
                  isGatewayAcid: true,
                  nowMs
                }
              )
              .pipe(Effect.orElseSucceed(() => null))
          }
          const balanceAfter = broker.getUsdCreditState().balance_usd_micros
          return {
            receiptId,
            outcome,
            usdMicros: 0,
            refundedUsdMicros: refunded.refundedUsdMicros,
            debitedUsdMicros: refunded.debitedUsdMicros,
            formattedRefundUsd: formatUsdMicrosExact(refunded.refundedUsdMicros),
            balanceAfterUsdMicros: balanceAfter,
            buyerRefundMsat: refunded.receiptEnvelope.buyerRefundMsat,
            receiptDigest: refunded.receiptEnvelope.receiptDigest,
            receiptJcs: refunded.receiptEnvelope.jcs,
            receipt: refunded.receiptEnvelope.receipt
          }
        }),

      getReceipt: (accountId, receiptId) =>
        Effect.gen(function* () {
          const broker = yield* getOrCreateBrokerEffect(accountId)
          const record = broker.getRecordByReceiptId(receiptId)
          if (!record) {
            return yield* new PluginClearingRouteError({
              status: 404,
              code: "receipt_not_found",
              message: `Capability receipt "${receiptId}" not found.`
            })
          }
          return {
            receiptId: record.receiptEnvelope.receipt.receipt_id,
            usdMicros: record.debitedUsdMicros,
            debitedUsdMicros: record.debitedUsdMicros,
            refundedUsdMicros: record.refundedUsdMicros,
            formattedUsd: formatUsdMicrosExact(record.debitedUsdMicros),
            buyerRefundMsat: record.receiptEnvelope.buyerRefundMsat,
            receiptDigest: record.receiptEnvelope.receiptDigest,
            receiptJcs: record.receiptEnvelope.jcs,
            receipt: record.receiptEnvelope.receipt
          }
        }),

      sweepRoyalties: (input) =>
        Effect.gen(function* () {
          const swept = yield* sharedSweeper
            .sweepSettledRoyaltiesEffect({
              network: input.network,
              periodId: input.periodId,
              verdictDigest: input.verdictDigest,
              settlementDriver: options.settlementDriver,
              replayKeys: input.replayKeys
            })
            .pipe(Effect.mapError((err) => mapDomainToRouteError(err)))
          if (options.explorerLedger) {
            for (const entry of swept.entries) {
              const commitment = entry.capabilityPayout.settlement_commitment.trim()
              if (!entry.capabilityPayout.real_bitcoin_moved || commitment.length === 0) continue
              const held = swept.heldSubSatoshiMsatByAuthor.get(entry.authorPubkey) ?? entry.heldAfterMsat
              yield* options.explorerLedger
                .recordRoyaltySweep({
                  authorPubkey: entry.authorPubkey,
                  sweptSats: entry.amountSat,
                  heldAfterMsat: held,
                  receiptsDigest: entry.receiptsDigest,
                  sparkTransferId: commitment
                })
                .pipe(Effect.orElseSucceed(() => null))
            }
          }
          return swept
        }),

      handleNipMktEnvelope: (input) =>
        Effect.try({
          try: () => {
            assertCommercialEventNotFrozenNip90(input.envelope)
            const validated = validateNipMktEnvelopeV1(input.envelope)

            let unlockedPlaintextUtf8: string | null = null
            if (input.unlockPreimageHex !== undefined || input.encryptedBundleBase64 !== undefined) {
              if (
                validated.payToDecrypt === null ||
                input.unlockPreimageHex === undefined ||
                input.encryptedBundleBase64 === undefined
              ) {
                throw new PluginClearingRouteError({
                  status: 400,
                  code: "invalid_pay_to_decrypt_request",
                  message:
                    "Unlocking a pay-to-decrypt bundle requires payToDecrypt metadata on the envelope plus both unlockPreimageHex and encryptedBundleBase64."
                })
              }
              const unlockedBytes = unlockPayToDecryptBundle({
                payToDecrypt: validated.payToDecrypt,
                encryptedBundleBase64: input.encryptedBundleBase64,
                preimageHex: input.unlockPreimageHex,
                pluginId: validated.pluginId,
                releaseDigest: validated.releaseDigest,
                sessionTagH: validated.sessionTagH
              })
              unlockedPlaintextUtf8 = Buffer.from(unlockedBytes).toString("utf8")
            }

            const appended = mktLedger.appendEnvelope(validated)

            return {
              envelope: appended.envelope,
              recordDigest: appended.recordDigest,
              seq: appended.seq,
              unlockedPlaintextUtf8
            }
          },
          catch: (err) => mapDomainToRouteError(err)
        })
    }
  }

  static readonly layerMemory = (
    options?: PluginClearingServiceOptions
  ): Layer.Layer<PluginClearingService> =>
    Layer.sync(PluginClearingService, () => PluginClearingService.makeMemory(options))

  static readonly layerFromEnv: Layer.Layer<PluginClearingService> = Layer.effect(
    PluginClearingService,
    Effect.gen(function* () {
      const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
      const explorerLedgerOpt = yield* Effect.serviceOption(ExplorerLedgerService)
      const teamStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
      return PluginClearingService.makeMemory({
        ...(creditLedgerOpt._tag === "Some" ? { creditLedger: creditLedgerOpt.value } : {}),
        ...(explorerLedgerOpt._tag === "Some" ? { explorerLedger: explorerLedgerOpt.value } : {}),
        ...(teamStoreOpt._tag === "Some" ? { teamProjectStore: teamStoreOpt.value } : {})
      })
    })
  )

  static readonly layerConvex: Layer.Layer<PluginClearingService> =
    PluginClearingService.layerFromEnv
}

function mapDomainToRouteError(err: unknown): PluginClearingRouteError {
  if (err instanceof PluginClearingRouteError) return err
  if (err instanceof PluginGymAdmissionError) {
    return new PluginClearingRouteError({ status: 422, code: err.code, message: err.message })
  }
  if (err instanceof PluginRoyaltyDagError) {
    return new PluginClearingRouteError({ status: 400, code: err.code, message: err.message })
  }
  if (err instanceof PluginWireValidationError || err instanceof NonConvertibleXpError) {
    return new PluginClearingRouteError({ status: 400, code: err.reason, message: err.message })
  }
  if (err instanceof ConservationViolationError) {
    return new PluginClearingRouteError({ status: 422, code: err.reason, message: err.message })
  }
  if (err instanceof NipMktClearingError) {
    const status = err.code === "session_sequence_violation" ? 409 : 400
    return new PluginClearingRouteError({ status, code: err.code, message: err.message })
  }
  if (err instanceof AuthorRoyaltySweeperError) {
    const status = err.code === "receipt_already_swept" ? 409 : 400
    return new PluginClearingRouteError({ status, code: err.code, message: err.message })
  }
  if (err instanceof X402ClearingBrokerError) {
    const status = err.code === "unknown_receipt_id" ? 404 : err.code === "already_refunded" ? 409 : 400
    return new PluginClearingRouteError({ status, code: err.code, message: err.message })
  }
  return new PluginClearingRouteError({
    status: 400,
    code: "clearing_error",
    message: err instanceof Error ? err.message : String(err)
  })
}

const jsonNoStore = (body: unknown, status = 200): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" }
  }).pipe(Effect.orDie)

const decodeGuardedBodyWith = <A, I>(
  schema: Schema.Codec<A, I, never, never>,
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<A, PluginClearingRouteError> =>
  Effect.gen(function* () {
    const rawText = yield* req.text.pipe(
      Effect.mapError(() => new PluginClearingRouteError({ status: 400, code: "invalid_body", message: "Failed reading request body." }))
    )
    if (rawText.trim().length === 0) {
      return yield* new PluginClearingRouteError({ status: 400, code: "empty_body", message: "Request body must be non-empty JSON." })
    }
    const safeText = yield* assertMcpWireJsonSafeEffect(rawText).pipe(
      Effect.mapError((wireErr) => new PluginClearingRouteError({ status: 400, code: wireErr.reason, message: wireErr.message }))
    )
    const parsed = yield* Effect.try({
      try: () => JSON.parse(safeText) as unknown,
      catch: () => new PluginClearingRouteError({ status: 400, code: "invalid_json", message: "Request body must be valid JSON." })
    })
    return yield* Schema.decodeUnknownEffect(schema)(parsed).pipe(
      Effect.mapError((decodeErr) => new PluginClearingRouteError({ status: 400, code: "schema_validation_failed", message: decodeErr.message }))
    )
  })

const mapClearingHttpError = (err: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonNoStore({ error: "unauthenticated", message: err.message }, err.status)
  }
  const mapped = mapDomainToRouteError(err)
  return jsonNoStore({ error: mapped.code, code: mapped.code, message: mapped.message }, mapped.status)
}

const invokeCapHttpHandler = (
  authenticate: (req: HttpServerRequest.HttpServerRequest) => Effect.Effect<{
    readonly accountId: string
    readonly email?: string | undefined
    readonly organizationId?: string | undefined
  }, AuthError>,
  clearing: PluginClearingServiceApi,
  req: HttpServerRequest.HttpServerRequest,
  rawPluginId: string
) =>
  Effect.gen(function* () {
    const principal = yield* authenticate(req)
    const raw = yield* decodeGuardedBodyWith(Schema.Unknown, req)
    const obj = typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
    const hdrPayment = typeof req.headers["x-payment"] === "string" ? req.headers["x-payment"] : undefined
    const hdrPreimage = typeof req.headers["x-payment-preimage"] === "string" ? req.headers["x-payment-preimage"] : undefined
    const hdrTeamId = typeof req.headers["x-openagents-team-id"] === "string" ? req.headers["x-openagents-team-id"] : undefined
    const sim = clearing.allowTestSimulateOutcome === true ? obj["simulateOutcome"] : undefined
    const preimageHex = typeof obj["paymentPreimageHex"] === "string" ? obj["paymentPreimageHex"] : hdrPreimage
    const res = yield* clearing.invokeVerifiedPluginCapability(principal.accountId, {
      pluginId: rawPluginId.trim(),
      payload: obj["payload"] ?? obj,
      ...(typeof obj["requestDigest"] === "string" ? { requestDigest: obj["requestDigest"] } : {}),
      ...(hdrPayment ? { paymentHeader: hdrPayment } : {}),
      ...(preimageHex ? { paymentPreimageHex: preimageHex } : {}),
      ...(sim === "served" || sim === "failed_before_answer" || sim === "refunded" ? { simulateOutcome: sim } : {}),
      ...(Array.isArray(obj["secretValuesToScrub"])
        ? { secretValuesToScrub: obj["secretValuesToScrub"].filter((x): x is string => typeof x === "string") }
        : {}),
      ...(typeof obj["autoSweep"] === "boolean" ? { autoSweep: obj["autoSweep"] } : {}),
      requestedTeamId: hdrTeamId,
      email: principal.email,
      organizationId: principal.organizationId
    })
    return yield* jsonNoStore(res, res.ok ? 200 : 502)
  })

export const PluginClearingRoutes = HttpRouter.addAll(
  Effect.gen(function* () {
    const auth = yield* Auth
    const clearing = yield* PluginClearingService
    const ledgerOpt = yield* Effect.serviceOption(CreditLedgerService)

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method, req.url)

    return [
      declareRoute(PLUGIN_CLEARING_ROUTE_AUTH_SPECS.quoteCapability, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeGuardedBodyWith(QuoteCapabilityRequestSchema, req)
          const res = yield* clearing.quoteCapability(principal.accountId, body)
          return yield* jsonNoStore(res, 200)
        }).pipe(Effect.catch(mapClearingHttpError))
      ),

      declareRoute(PLUGIN_CLEARING_ROUTE_AUTH_SPECS.settleX402, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeGuardedBodyWith(SettleX402RequestSchema, req)
          const settled = yield* clearing.settleX402(principal.accountId, body)
          return yield* jsonNoStore(settled, settled.approved ? 200 : 402)
        }).pipe(Effect.catch(mapClearingHttpError))
      ),

      declareRoute(PLUGIN_CLEARING_ROUTE_AUTH_SPECS.refundX402, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const body = yield* decodeGuardedBodyWith(RefundX402RequestSchema, req)
          const outcome = body.outcome ?? "failed_before_answer"
          const refunded = yield* clearing.refundX402(principal.accountId, body.receiptId, outcome)
          return yield* jsonNoStore(refunded, 200)
        }).pipe(Effect.catch(mapClearingHttpError))
      ),

      declareRoute(PLUGIN_CLEARING_ROUTE_AUTH_SPECS.getReceipt, (req) =>
        Effect.gen(function* () {
          const principal = yield* authenticate(req)
          const pathname = new URL(req.url, "http://localhost").pathname
          const rawSeg = pathname.split("/").filter(Boolean).pop() ?? ""
          const receiptId = decodeURIComponent(rawSeg).trim()
          if (!receiptId || receiptId === "receipts") {
            return yield* jsonNoStore(
              { error: "invalid_receipt_id", code: "invalid_receipt_id", message: "Missing receiptId." },
              400
            )
          }
          const found = yield* clearing.getReceipt(principal.accountId, receiptId)
          return yield* jsonNoStore(found, 200)
        }).pipe(Effect.catch(mapClearingHttpError))
      ),

      declareRoute(PLUGIN_CLEARING_ROUTE_AUTH_SPECS.sweepRoyalties, (req) =>
        Effect.gen(function* () {
          yield* authenticate(req)
          const body = yield* decodeGuardedBodyWith(SweepRoyaltiesRequestSchema, req)
          const swept = yield* clearing.sweepRoyalties(body)
          const heldObject: Record<string, number> = {}
          for (const [pub, msat] of swept.heldSubSatoshiMsatByAuthor.entries()) {
            heldObject[pub] = msat
          }
          return yield* jsonNoStore(
            {
              entries: swept.entries,
              heldSubSatoshiMsatByAuthor: heldObject
            },
            200
          )
        }).pipe(Effect.catch(mapClearingHttpError))
      ),

      declareRoute(PLUGIN_CLEARING_ROUTE_AUTH_SPECS.mktEnvelope, (req) =>
        Effect.gen(function* () {
          yield* authenticate(req)
          const body = yield* decodeGuardedBodyWith(NipMktEnvelopeRequestSchema, req)
          const out = yield* clearing.handleNipMktEnvelope(body)
          return yield* jsonNoStore(out, 200)
        }).pipe(Effect.catch(mapClearingHttpError))
      ),

      declareRoute(ROUTE_REGISTER_VERIFIED_PLUGIN, (req) =>
        Effect.gen(function* () {
          yield* authenticate(req)
          const raw = yield* decodeGuardedBodyWith(Schema.Unknown, req)
          const body = raw as RegisterVerifiedGatewayPluginInput
          const cert = yield* clearing.registerVerifiedGatewayPlugin(body)
          return yield* jsonNoStore(cert, 201)
        }).pipe(Effect.catch(mapClearingHttpError))
      ),

      declareRoute(ROUTE_LIST_VERIFIED_PLUGINS, () =>
        Effect.gen(function* () {
          const plugins = yield* clearing.listVerifiedGatewayPlugins()
          return yield* jsonNoStore({ plugins }, 200)
        }).pipe(Effect.catch(mapClearingHttpError))
      ),

      declareRoute(ROUTE_INVOKE_PLUGIN_CAP_SINGLE, (req) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params
          return yield* invokeCapHttpHandler(authenticate, clearing, req, decodeURIComponent(params["pluginId"] ?? ""))
        }).pipe(Effect.catch(mapClearingHttpError))
      ),

      declareRoute(ROUTE_INVOKE_PLUGIN_CAP_NAMESPACED, (req) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params
          const pluginId = `${decodeURIComponent(params["namespace"] ?? "")}/${decodeURIComponent(params["name"] ?? "")}`
          return yield* invokeCapHttpHandler(authenticate, clearing, req, pluginId)
        }).pipe(Effect.catch(mapClearingHttpError))
      ),

      declareRoute(ROUTE_PLUGIN_CONSOLE_COALESCE, (req) =>
        Effect.gen(function* () {
          const plugins = yield* clearing.listVerifiedGatewayPlugins()
          const principalOpt = yield* authenticate(req).pipe(Effect.option)
          let signedIn = false
          let formattedBalanceUsd = "$0.00"
          if (principalOpt._tag === "Some" && principalOpt.value.accountId.trim().length > 0 && principalOpt.value.accountId !== "dev_local") {
            signedIn = true
            if (ledgerOpt._tag === "Some") {
              const summary = yield* ledgerOpt.value
                .getAccountSummary(principalOpt.value.accountId)
                .pipe(Effect.orElseSucceed(() => null))
              const spendable = summary ? (summary.spendableUsdMicros ?? summary.balanceUsdMicros) : 0
              formattedBalanceUsd = formatUsdCredits(spendable)
            }
          }
          const coalesceApp = CoalesceApp.define({
            name: "openagents-plugin-console",
            config: { assetVersion: "v1" },
            routes: (router) => {
              router.get("/api/v1/plugins/console", (ctx) =>
                PluginConsoleCoalescePage.render(ctx, {
                  ...DEFAULT_PLUGIN_CONSOLE_PROPS,
                  signedIn,
                  formattedBalanceUsd,
                  plugins: [...plugins]
                })
              )
            }
          })
          const webHeaders = new Headers()
          for (const [k, v] of Object.entries(req.headers)) {
            if (typeof v === "string") webHeaders.set(k, v)
          }
          const url = req.url.startsWith("http") ? req.url : `http://localhost${req.url}`
          const webRes = yield* Effect.promise(() =>
            coalesceApp.handle(new Request(url, { method: "GET", headers: webHeaders }))
          )
          const textBody = yield* Effect.promise(() => webRes.text())
          const outHeaders: Record<string, string> = {}
          webRes.headers.forEach((val, key) => {
            outHeaders[key] = val
          })
          return HttpServerResponse.text(textBody, { status: webRes.status, headers: outHeaders })
        }).pipe(Effect.catch(mapClearingHttpError))
      )
    ]
  })
)
