import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  BriefingItemStatus,
  MuteBriefingTopicRequest,
  RunBriefingsRequest,
  SubscribeBriefingSourceRequest,
  UpdateBriefingStatusRequest
} from "@openagentsinc/shared/briefings.ts"
import { Auth, AuthError } from "../Auth.ts"
import { BriefingService, BriefingServiceError } from "../BriefingService.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_LIST_BRIEFINGS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/briefings",
  authScope: "authenticated",
  summary: "List ingested high-signal daily briefings, subscriptions, and muted topics"
}

const ROUTE_LIST_BRIEFING_SOURCES: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/briefings/sources",
  authScope: "authenticated",
  summary: "List subscribed RSS, Atom, arXiv, HN, web, and email digest briefing sources"
}

const ROUTE_SUBSCRIBE_BRIEFING_SOURCE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/briefings/sources",
  authScope: "authenticated",
  summary: "Subscribe a public HTTPS feed or digest source for anti-slop daily briefings"
}

const ROUTE_MUTE_BRIEFING_TOPIC: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/briefings/mute",
  authScope: "authenticated",
  summary: "Mute a topic across briefing sources and filter matching unread briefing cards"
}

const ROUTE_RUN_BRIEFINGS_NOW: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/briefings/run",
  authScope: "authenticated",
  summary: "Fetch subscribed sources, filter slop, deduplicate via MemoryLedgerStore, and ingest new high-signal briefings"
}

const ROUTE_UPDATE_BRIEFING_STATUS: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/briefings/:itemId",
  authScope: "authenticated",
  summary: "Update a briefing item status (unread, read, saved, or muted)"
}

export const BRIEFING_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST_BRIEFINGS,
  ROUTE_LIST_BRIEFING_SOURCES,
  ROUTE_SUBSCRIBE_BRIEFING_SOURCE,
  ROUTE_MUTE_BRIEFING_TOPIC,
  ROUTE_RUN_BRIEFINGS_NOW,
  ROUTE_UPDATE_BRIEFING_STATUS
]

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

const readJsonBody = <S extends Schema.Top & { readonly DecodingServices: never }>(
  req: HttpServerRequest.HttpServerRequest,
  schema: S
): Effect.Effect<S["Type"], BriefingServiceError> =>
  req.json.pipe(
    Effect.mapError(
      () => new BriefingServiceError("Invalid JSON request body.", 400, "invalid_input")
    ),
    Effect.flatMap((raw) =>
      Schema.decodeUnknownEffect(schema)(raw).pipe(
        Effect.mapError(
          (err) =>
            new BriefingServiceError(
              `Invalid briefing payload: ${String(err)}`,
              400,
              "invalid_input"
            )
        )
      )
    )
  )

const readOptionalJsonBody = <S extends Schema.Top & { readonly DecodingServices: never }>(
  req: HttpServerRequest.HttpServerRequest,
  schema: S
): Effect.Effect<S["Type"], BriefingServiceError> =>
  req.text.pipe(
    Effect.mapError(
      () => new BriefingServiceError("Unable to read request body.", 400, "invalid_input")
    ),
    Effect.flatMap((rawText) => {
      const trimmed = rawText.trim()
      let parsed: unknown = {}
      if (trimmed.length > 0) {
        try {
          parsed = JSON.parse(trimmed)
        } catch {
          return Effect.fail(
            new BriefingServiceError("Invalid JSON request body.", 400, "invalid_input")
          )
        }
      }
      return Schema.decodeUnknownEffect(schema)(parsed).pipe(
        Effect.mapError(
          (err) =>
            new BriefingServiceError(
              `Invalid briefing payload: ${String(err)}`,
              400,
              "invalid_input"
            )
        )
      )
    })
  )

const mapError = (err: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
  }
  if (err instanceof BriefingServiceError) {
    return jsonResponse({ error: err.message, code: err.code }, err.status)
  }
  return jsonResponse({ error: "Internal briefing service error.", code: "internal_error" }, 500)
}

const readItemIdParam = Effect.gen(function*() {
  const params = yield* HttpRouter.params
  const itemId = decodeURIComponent((params["itemId"] ?? "").trim())
  if (!itemId || itemId.length > 128) {
    return yield* Effect.fail(
      new BriefingServiceError("Invalid briefing itemId.", 400, "invalid_input")
    )
  }
  return itemId
})

export const BriefingRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const briefings = yield* BriefingService

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

    return [
      declareRoute(ROUTE_LIST_BRIEFINGS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const parsedUrl = new URL(req.url, "http://localhost")
          const rawStatus = parsedUrl.searchParams.get("status")?.trim()
          const decodedStatus =
            rawStatus && rawStatus.length > 0
              ? Schema.decodeUnknownOption(BriefingItemStatus)(rawStatus)
              : null
          const rawLimit = parsedUrl.searchParams.get("limit")
          const parsedLimit =
            rawLimit !== null ? Number.parseInt(rawLimit, 10) : undefined
          const includeMuted = parsedUrl.searchParams.get("includeMuted") === "true"

          const listed = yield* briefings.listBriefings(principal.accountId, {
            ...(decodedStatus && decodedStatus._tag === "Some"
              ? { status: decodedStatus.value }
              : {}),
            ...(includeMuted ? { includeMuted: true } : {}),
            ...(parsedLimit !== undefined && Number.isFinite(parsedLimit)
              ? { limit: parsedLimit }
              : {})
          })
          return yield* jsonResponse(listed)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_LIST_BRIEFING_SOURCES, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const sources = yield* briefings.listSources(principal.accountId)
          return yield* jsonResponse({ sources, count: sources.length })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_SUBSCRIBE_BRIEFING_SOURCE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonBody(req, SubscribeBriefingSourceRequest)
          const source = yield* briefings.subscribeSource(principal.accountId, body)
          return yield* jsonResponse({ ok: true, source }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_MUTE_BRIEFING_TOPIC, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonBody(req, MuteBriefingTopicRequest)
          const result = yield* briefings.muteTopic(principal.accountId, body)
          return yield* jsonResponse({ ok: true, ...result })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_RUN_BRIEFINGS_NOW, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readOptionalJsonBody(req, RunBriefingsRequest)
          const summary = yield* briefings.runBriefingsNow(principal.accountId, body)
          return yield* jsonResponse({ ok: true, ...summary })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_UPDATE_BRIEFING_STATUS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const itemId = yield* readItemIdParam
          const body = yield* readJsonBody(req, UpdateBriefingStatusRequest)
          const item = yield* briefings.markBriefingStatus(
            principal.accountId,
            itemId,
            body.status
          )
          return yield* jsonResponse({ ok: true, item })
        }).pipe(Effect.catch(mapError))
      )
    ]
  })
)
