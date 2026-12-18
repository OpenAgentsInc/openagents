import {
  BrokerQuoteV1Schema,
  CheckBrokerDigestsRequestSchema,
  CheckBrokerDigestsResponseSchema,
  QuoteRequestV1Schema,
  SaleSettlementReceiptV1Schema,
  SellTracesRequestV1Schema,
  type BrokerQuoteV1,
  type CheckBrokerDigestsRequest,
  type CheckBrokerDigestsResponse,
  type QuoteRequestV1,
  type SaleSettlementReceiptV1,
  type SellTracesRequestV1
} from "@openagentsinc/shared/trace-broker.ts"
import { Context, Effect, Layer, Schema } from "effect"
import { TraceSellerBrokerError } from "./errors.ts"

export interface DataBrokerClientShape {
  readonly checkDigests: (
    req: CheckBrokerDigestsRequest
  ) => Effect.Effect<CheckBrokerDigestsResponse, TraceSellerBrokerError>
  readonly estimate: (
    req: QuoteRequestV1
  ) => Effect.Effect<BrokerQuoteV1, TraceSellerBrokerError>
  readonly sell: (
    req: SellTracesRequestV1
  ) => Effect.Effect<SaleSettlementReceiptV1, TraceSellerBrokerError>
  readonly getPurchase: (
    purchaseId: string
  ) => Effect.Effect<SaleSettlementReceiptV1, TraceSellerBrokerError>
}

export class DataBrokerClient extends Context.Service<
  DataBrokerClient,
  DataBrokerClientShape
>()("@openagentsinc/trace-seller/DataBrokerClient") {}

export interface DataBrokerHttpClientOptions {
  readonly getBaseUrl: () => string
  readonly getAuthToken: () => string | undefined
  readonly psionicVersion: string
  readonly fetchImpl?: typeof globalThis.fetch | undefined
}

const trimTrailingSlash = (url: string): string => url.replace(/\/+$/, "")

export const makeDataBrokerHttpClientLayer = (
  options: DataBrokerHttpClientOptions
): Layer.Layer<DataBrokerClient> =>
  Layer.sync(DataBrokerClient, () => {
    const fetchFn = options.fetchImpl ?? globalThis.fetch

    const requestJson = <A, I>(
      method: "GET" | "POST",
      routePath: string,
      body: unknown | undefined,
      responseSchema: Schema.Codec<A, I, never, never>
    ): Effect.Effect<A, TraceSellerBrokerError> =>
      Effect.tryPromise({
        try: async () => {
          const token = options.getAuthToken()?.trim()
          if (!token) {
            throw new TraceSellerBrokerError({
              status: 401,
              code: "missing_openagents_auth",
              message:
                "Missing OpenAgents Cloud API token (set OPENAGENTS_API_KEY or log in via Psionic Code)."
            })
          }
          const url = `${trimTrailingSlash(options.getBaseUrl())}${routePath}`
          const res = await fetchFn(url, {
            method,
            headers: {
              "content-type": "application/json",
              authorization: `Bearer ${token}`,
              "x-psionic-code-version": options.psionicVersion
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {})
          })

          let parsedBody: unknown = null
          const rawText = await res.text()
          if (rawText.trim().length > 0) {
            try {
              parsedBody = JSON.parse(rawText)
            } catch {
              parsedBody = { message: rawText }
            }
          }

          if (res.status >= 400) {
            const errObj =
              typeof parsedBody === "object" && parsedBody !== null
                ? (parsedBody as Record<string, unknown>)
                : {}
            const code =
              typeof errObj["error"] === "string"
                ? errObj["error"]
                : typeof errObj["code"] === "string"
                  ? errObj["code"]
                  : `http_${res.status}`
            const message =
              typeof errObj["message"] === "string"
                ? errObj["message"]
                : `Broker request ${method} ${routePath} failed with HTTP ${res.status}.`
            throw new TraceSellerBrokerError({
              status: res.status,
              code,
              message
            })
          }

          return Schema.decodeUnknownSync(responseSchema)(parsedBody)
        },
        catch: (err) => {
          if (err instanceof TraceSellerBrokerError) return err
          return new TraceSellerBrokerError({
            status: 502,
            code: "broker_network_or_decode_error",
            message: err instanceof Error ? err.message : String(err)
          })
        }
      })

    return {
      checkDigests: (req) => {
        const encoded = Schema.encodeSync(CheckBrokerDigestsRequestSchema)(req)
        return requestJson(
          "POST",
          "/api/v1/data-broker/check-digests",
          encoded,
          CheckBrokerDigestsResponseSchema
        )
      },
      estimate: (req) => {
        const encoded = Schema.encodeSync(QuoteRequestV1Schema)(req)
        return requestJson("POST", "/api/v1/data-broker/estimate", encoded, BrokerQuoteV1Schema)
      },
      sell: (req) => {
        const encoded = Schema.encodeSync(SellTracesRequestV1Schema)(req)
        return requestJson(
          "POST",
          "/api/v1/data-broker/sell",
          encoded,
          SaleSettlementReceiptV1Schema
        )
      },
      getPurchase: (purchaseId) =>
        requestJson(
          "GET",
          `/api/v1/data-broker/purchases/${encodeURIComponent(purchaseId)}`,
          undefined,
          SaleSettlementReceiptV1Schema
        )
    }
  })
