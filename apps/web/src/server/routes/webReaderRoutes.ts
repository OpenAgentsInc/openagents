/**
 * Authenticated metered Web Search & URL/PDF Reader HTTP routes (`#49` / ADE-1):
 *   - `POST /api/web/search` — Exa metered search with parameter clamping & cost accounting
 *   - `POST /api/web/fetch`  — Exa contents or SSRF-safe direct HTML/arXiv/PDF ingestion
 */
import { Effect, Schema } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { WebFetchRequestSchema, WebSearchRequestSchema } from "@openagentsinc/shared/web-reader.ts"
import { Auth, AuthError } from "../Auth.ts"
import { UrlReaderError, UrlReaderService } from "../UrlReaderService.ts"
import {
  declareRoute,
  WEB_READER_ROUTE_AUTH_SPECS,
  WEB_READER_ROUTE_SPECS
} from "./routeAuth.ts"

export { WEB_READER_ROUTE_SPECS }

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

const mapWebReaderError = (
  err: unknown
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
  }
  if (err instanceof UrlReaderError) {
    return jsonResponse({ error: err.message, code: err.code }, err.status)
  }
  return jsonResponse(
    {
      error: err instanceof Error ? err.message : "Web reader request failed.",
      code: "invalid_input"
    },
    400
  )
}

export const WebReaderRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const readerOpt = yield* Effect.serviceOption(UrlReaderService)
    const reader =
      readerOpt._tag === "Some"
        ? readerOpt.value
        : yield* Effect.provide(UrlReaderService, UrlReaderService.layerFromEnv)

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

    return [
      declareRoute(WEB_READER_ROUTE_AUTH_SPECS.searchWeb, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const raw = yield* req.json.pipe(
            Effect.mapError(() => new UrlReaderError("Request body must be valid JSON.", "invalid_input", 400))
          )
          const parsed = yield* Schema.decodeUnknownEffect(WebSearchRequestSchema)(raw).pipe(
            Effect.mapError(() => new UrlReaderError("Invalid web search payload.", "invalid_input", 400))
          )
          const res = yield* reader.search(parsed, { accountId: principal.accountId })
          return yield* jsonResponse(res, 200)
        }).pipe(Effect.catch(mapWebReaderError))
      ),

      declareRoute(WEB_READER_ROUTE_AUTH_SPECS.fetchWeb, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const raw = yield* req.json.pipe(
            Effect.mapError(() => new UrlReaderError("Request body must be valid JSON.", "invalid_input", 400))
          )
          const parsed = yield* Schema.decodeUnknownEffect(WebFetchRequestSchema)(raw).pipe(
            Effect.mapError(() => new UrlReaderError("Invalid web fetch payload.", "invalid_input", 400))
          )
          const res = yield* reader.fetchUrls(parsed, { accountId: principal.accountId })
          return yield* jsonResponse(res, 200)
        }).pipe(Effect.catch(mapWebReaderError))
      )
    ]
  })
)
