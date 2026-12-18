import {
  buildAndSignTraceSaleAgreement,
  verifyTraceSaleAgreement,
  type AgreementTraceEntry,
  type BrokerQuoteV1,
  type TraceSaleAgreementV1
} from "@openagentsinc/shared/trace-broker.ts"
import type { SignedNostrEventPayload } from "@openagentsinc/shared/sovereign-identity.ts"
import { Effect } from "effect"
import type { TraceSellerConfigV1 } from "./config.ts"
import {
  TraceSellerSeedCustodyError,
  TraceSellerTermsNotAcceptedError
} from "./errors.ts"
import { SeedCustody } from "./wallet/custody.ts"

export interface AutoSignAgreementRequest {
  readonly config: TraceSellerConfigV1
  readonly quote: BrokerQuoteV1
  readonly bolt11: string
  readonly paymentHash: string
  readonly traces: ReadonlyArray<AgreementTraceEntry>
  readonly signedAtMs?: number | undefined
}

export interface SignedTraceSaleBundle {
  readonly agreement: TraceSaleAgreementV1
  readonly signedEvent: SignedNostrEventPayload
  readonly sellerNpub: string
}

/**
 * Automatically signs `TraceSaleAgreementV1` (`kind: 31920`) with the agent's NIP-06
 * key ONLY when the user has explicitly enabled Trace Seller AND accepted the exact
 * `termsVersion` + `termsSha256` requested by the Data Broker quote.
 */
export const autoSignTraceSaleAgreement = Effect.fn(
  "TraceSeller.autoSignTraceSaleAgreement"
)(function* (
  req: AutoSignAgreementRequest
): Effect.fn.Return<
  SignedTraceSaleBundle,
  TraceSellerTermsNotAcceptedError | TraceSellerSeedCustodyError,
  SeedCustody
> {
  if (
    !req.config.enabled ||
    req.config.acceptedTermsVersion !== req.quote.termsVersion ||
    req.config.acceptedTermsSha256 !== req.quote.termsSha256
  ) {
    return yield* new TraceSellerTermsNotAcceptedError({
      requiredTermsVersion: req.quote.termsVersion,
      requiredTermsSha256: req.quote.termsSha256,
      acceptedTermsVersion: req.config.acceptedTermsVersion,
      message: `Trace Seller cannot auto-sign terms ${req.quote.termsVersion} (${req.quote.termsSha256.slice(0, 12)}...): user must accept the current terms via 'trace-seller enable --accept-terms ${req.quote.termsVersion}'.`
    })
  }

  const custody = yield* SeedCustody
  const identity = yield* custody.getAgentIdentity()

  const built = yield* Effect.try({
    try: () =>
      buildAndSignTraceSaleAgreement({
        quote: req.quote,
        bolt11: req.bolt11,
        paymentHash: req.paymentHash,
        traces: req.traces,
        privateKeyHex: identity.privateKeyHex,
        signedAtMs: req.signedAtMs
      }),
    catch: (err) =>
      new TraceSellerSeedCustodyError({
        code: "agreement_sign_failed",
        message: err instanceof Error ? err.message : String(err)
      })
  })

  const verified = verifyTraceSaleAgreement(built.signedEvent, req.quote)
  if (!verified.ok) {
    return yield* new TraceSellerSeedCustodyError({
      code: "agreement_self_verify_failed",
      message: `Locally signed agreement failed self-verification: ${verified.reason}`
    })
  }

  return built
})
