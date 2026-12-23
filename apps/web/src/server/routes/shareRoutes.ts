/**
 * Secret-scrubbed Fragment-Key `AES-256-GCM` Read-Only Session Permalink Routes (`#15050`).
 *
 * Endpoints:
 *   - `POST /api/v1/shares` — Upload client-encrypted `AES-256-GCM` ciphertext (or `--public`
 *     secret-scanned snapshot) and mint `{ shareId, revokeToken }`.
 *   - `GET /api/v1/shares/:shareId` — Fetch ciphertext/snapshot (`404` immediately if missing,
 *     revoked, or expired).
 *   - `DELETE /api/v1/shares/:shareId` — Revoke share via `X-OpenAgents-Revoke-Token` HMAC or
 *     authenticated owner account (`404` immediately thereafter).
 *
 * Every response sets `X-Robots-Tag: noindex, nofollow` and `Cache-Control: no-store`.
 */
import { Effect, Option, Schema } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { CreateSharedSessionRequest } from "@openagentsinc/shared/session-shares.ts"
import { Auth } from "../Auth.ts"
import { createMemoryRateLimiter, type RateLimitPolicy } from "../RateLimitService.ts"
import { SharedSessionStore, SharedSessionStoreError } from "../SharedSessionStore.ts"
import {
  declareRoute,
  SHARE_ROUTE_AUTH_SPECS,
  SHARE_ROUTE_SPECS
} from "./routeAuth.ts"

export { SHARE_ROUTE_SPECS }

const NOINDEX_NOSTORE_HEADERS = {
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow"
} as const

const SHARE_CREATE_RATE_POLICY: RateLimitPolicy = {
  name: "share-create",
  limit: 30,
  windowSeconds: 600
}

const jsonShareResponse = (body: unknown, status = 200) =>
  HttpServerResponse.json(body, {
    status,
    headers: NOINDEX_NOSTORE_HEADERS
  }).pipe(Effect.orDie)

const jsonShareError = (message: string, status: number, code: string) =>
  HttpServerResponse.json(
    { ok: false, error: message, code },
    {
      status,
      headers: NOINDEX_NOSTORE_HEADERS
    }
  ).pipe(Effect.orDie)

const extractClientIp = (req: HttpServerRequest.HttpServerRequest): string => {
  const fwd = req.headers["x-forwarded-for"]
  if (typeof fwd === "string" && fwd.trim().length > 0) {
    return (fwd.split(",")[0] ?? "local").trim().slice(0, 80)
  }
  const realIp = req.headers["x-real-ip"]
  if (typeof realIp === "string" && realIp.trim().length > 0) {
    return realIp.trim().slice(0, 80)
  }
  return "local"
}

const extractRevokeTokenFromHeaders = (
  req: HttpServerRequest.HttpServerRequest
): string | undefined => {
  const explicit = req.headers["x-openagents-revoke-token"]
  if (typeof explicit === "string" && explicit.trim().length > 0) {
    return explicit.trim()
  }
  const authHeader = req.headers["authorization"]
  if (typeof authHeader === "string") {
    const match = /^Bearer\s+(shr_rev_[A-Za-z0-9_-]{16,128})$/i.exec(authHeader.trim())
    if (match?.[1]) return match[1]
  }
  return undefined
}

const mapShareError = (err: unknown) => {
  if (err instanceof SharedSessionStoreError) {
    return jsonShareError(err.message, err.status, err.code)
  }
  return jsonShareError(
    err instanceof Error ? err.message : "Unexpected share error.",
    500,
    "internal_error"
  )
}

export const ShareRoutes = HttpRouter.addAll(
  Effect.gen(function* () {
    const storeOpt = yield* Effect.serviceOption(SharedSessionStore)
    const store = storeOpt._tag === "Some" ? storeOpt.value : SharedSessionStore.makeMemory()
    const authOpt = yield* Effect.serviceOption(Auth)
    const createLimiter = createMemoryRateLimiter({ maxEntries: 2_048 })

    const resolveOptionalAccountId = (
      req: HttpServerRequest.HttpServerRequest
    ): Effect.Effect<string | undefined> => {
      if (authOpt._tag === "None") return Effect.succeed(undefined)
      return authOpt.value.resolveHeaders(req.headers, req.method).pipe(
        Effect.map((principal) =>
          principal.authMethod !== "dev_local" && principal.accountId.trim().length > 0
            ? principal.accountId
            : undefined
        ),
        Effect.orElseSucceed(() => undefined)
      )
    }

    return [
      declareRoute(SHARE_ROUTE_AUTH_SPECS.createShare, (req) =>
        Effect.gen(function* () {
          const ip = extractClientIp(req)
          const rl = createLimiter.consume(`share_create:${ip}`, SHARE_CREATE_RATE_POLICY)
          if (!rl.allowed) {
            return yield* jsonShareError(
              "Too many share uploads. Try again shortly.",
              429,
              "rate_limited"
            )
          }

          const rawText = yield* req.text.pipe(
            Effect.mapError(
              () =>
                new SharedSessionStoreError({
                  message: "Failed to read share request body.",
                  status: 400,
                  code: "bad_request"
                })
            )
          )
          let rawObj: unknown
          try {
            rawObj = JSON.parse(rawText)
          } catch {
            return yield* jsonShareError("Request body must be valid JSON.", 400, "invalid_json")
          }
          const decodedOpt = Schema.decodeUnknownOption(CreateSharedSessionRequest)(rawObj)
          if (Option.isNone(decodedOpt)) {
            return yield* jsonShareError(
              "Invalid share request payload.",
              400,
              "invalid_request_schema"
            )
          }

          const ownerAccountId = yield* resolveOptionalAccountId(req)
          const created = yield* store.createShare({
            ...decodedOpt.value,
            ...(ownerAccountId ? { ownerAccountId } : {})
          })
          return yield* jsonShareResponse(created, 201)
        }).pipe(Effect.catch(mapShareError))
      ),

      declareRoute(SHARE_ROUTE_AUTH_SPECS.getShare, () =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params
          const shareId = (params["shareId"] ?? "").trim()
          const found = yield* store.getShare(shareId)
          if (!found) {
            return yield* jsonShareError("Shared session not found.", 404, "not_found")
          }
          return yield* jsonShareResponse(found, 200)
        }).pipe(Effect.catch(mapShareError))
      ),

      declareRoute(SHARE_ROUTE_AUTH_SPECS.revokeShare, (req) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params
          const shareId = (params["shareId"] ?? "").trim()
          const revokeToken = extractRevokeTokenFromHeaders(req)
          const callerAccountId = yield* resolveOptionalAccountId(req)
          const revoked = yield* store.revokeShare({
            shareId,
            ...(revokeToken ? { revokeToken } : {}),
            ...(callerAccountId ? { callerAccountId } : {})
          })
          return yield* jsonShareResponse(revoked, 200)
        }).pipe(Effect.catch(mapShareError))
      )
    ]
  })
)
