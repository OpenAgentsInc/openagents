/**
 * OpenAgents Data Broker HTTP routes (`/api/v1/data-broker/*`).
 *
 * Strictly gated to Psionic Code >= 0.5.0 AND `OA_DATA_BROKER_V04_ENABLED=1`
 * (disabled by default in v0.3 and v0.4 so nothing of it is active before v0.5).
 */
import {
  CheckBrokerDigestsRequestSchema,
  isPsionicVersionAtLeast05,
  QuoteRequestV1Schema,
  SellTracesRequestV1Schema
} from "@openagentsinc/shared/trace-broker.ts"
import { Effect, Schema } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { Auth, AuthError } from "../Auth.ts"
import { DataBrokerError, DataBrokerService } from "../dataBroker/DataBrokerService.ts"
import {
  DATA_BROKER_ROUTE_AUTH_SPECS,
  DATA_BROKER_ROUTE_SPECS,
  declareRoute
} from "./routeAuth.ts"

export { DATA_BROKER_ROUTE_SPECS }

const jsonNoStore = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      "x-content-type-options": "nosniff"
    }
  }).pipe(Effect.orDie)

const decodeBodyWith = <A, I>(
  schema: Schema.Codec<A, I, never, never>,
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<A, DataBrokerError> =>
  Effect.gen(function* () {
    const raw = yield* req.text.pipe(
      Effect.mapError(
        () =>
          new DataBrokerError({
            status: 400,
            code: "invalid_body",
            message: "Failed to read request body."
          })
      )
    )
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return yield* new DataBrokerError({
        status: 400,
        code: "invalid_json",
        message: "Request body must be valid JSON."
      })
    }
    return yield* Schema.decodeUnknownEffect(schema)(parsed).pipe(
      Effect.mapError(
        (err) =>
          new DataBrokerError({
            status: 400,
            code: "schema_validation_failed",
            message: err.message
          })
      )
    )
  })

const enforceV04ClientHeader = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<void, DataBrokerError> => {
  const rawVer = req.headers["x-psionic-code-version"]
  const ver = typeof rawVer === "string" ? rawVer.trim() : ""
  if (!ver || !isPsionicVersionAtLeast05(ver)) {
    return Effect.fail(
      new DataBrokerError({
        status: 403,
        code: "psionic_v05_required",
        message: `OpenAgents Data Broker requires Psionic Code >= 0.5.0 (received "${ver || "missing"}").`
      })
    )
  }
  return Effect.void
}

const mapDataBrokerError = (
  err: unknown
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonNoStore({ error: "unauthenticated", message: err.message }, err.status)
  }
  if (err instanceof DataBrokerError) {
    return jsonNoStore(
      { error: err.code, code: err.code, message: err.message },
      err.status
    )
  }
  return jsonNoStore(
    {
      error: "internal_error",
      message: err instanceof Error ? err.message : "Data Broker request failed."
    },
    500
  )
}

export const DataBrokerRoutes = HttpRouter.addAll(
  Effect.gen(function* () {
    const auth = yield* Auth
    const broker = yield* DataBrokerService

    const requireEnabledAndAuth = (req: HttpServerRequest.HttpServerRequest) =>
      Effect.gen(function* () {
        if (!broker.isV04BrokerEnabled()) {
          return yield* new DataBrokerError({
            status: 404,
            code: "not_found",
            message: "Not found."
          })
        }
        yield* enforceV04ClientHeader(req)
        return yield* auth.resolveHeaders(req.headers, req.method, req.url)
      })

    return [
      declareRoute(DATA_BROKER_ROUTE_AUTH_SPECS.checkDigests, (req) =>
        Effect.gen(function* () {
          const principal = yield* requireEnabledAndAuth(req)
          const payload = yield* decodeBodyWith(CheckBrokerDigestsRequestSchema, req)
          const res = yield* broker.checkDigests(principal.accountId, payload)
          return yield* jsonNoStore(res, 200)
        }).pipe(Effect.catch(mapDataBrokerError))
      ),

      declareRoute(DATA_BROKER_ROUTE_AUTH_SPECS.estimate, (req) =>
        Effect.gen(function* () {
          const principal = yield* requireEnabledAndAuth(req)
          const payload = yield* decodeBodyWith(QuoteRequestV1Schema, req)
          const quote = yield* broker.estimate(principal.accountId, payload)
          return yield* jsonNoStore(quote, 200)
        }).pipe(Effect.catch(mapDataBrokerError))
      ),

      declareRoute(DATA_BROKER_ROUTE_AUTH_SPECS.sell, (req) =>
        Effect.gen(function* () {
          const principal = yield* requireEnabledAndAuth(req)
          const payload = yield* decodeBodyWith(SellTracesRequestV1Schema, req)
          const receipt = yield* broker.sell(principal.accountId, payload)
          const status = receipt.status === "payout_in_flight" ? 202 : 200
          return yield* jsonNoStore(receipt, status)
        }).pipe(Effect.catch(mapDataBrokerError))
      ),

      declareRoute(DATA_BROKER_ROUTE_AUTH_SPECS.getPurchase, (req) =>
        Effect.gen(function* () {
          const principal = yield* requireEnabledAndAuth(req)
          const pathname = new URL(req.url, "http://localhost").pathname
          const rawSeg = pathname.split("/").filter(Boolean).pop() ?? ""
          const purchaseId = decodeURIComponent(rawSeg).trim()
          if (!purchaseId || purchaseId === "purchases") {
            return yield* jsonNoStore(
              { error: "invalid_purchase_id", message: "Missing purchaseId." },
              400
            )
          }
          const receipt = yield* broker.getPurchase(principal.accountId, purchaseId)
          return yield* jsonNoStore(receipt, 200)
        }).pipe(Effect.catch(mapDataBrokerError))
      )
    ]
  })
)
