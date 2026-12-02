import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  NotificationPreferencesPatch,
  RegisterMobilePushDeviceRequest,
  RotateMobilePushTokensRequest,
  UpdateMobilePushPreferencesRequest
} from "@openagentsinc/shared/mobile-notifications.ts"
import { Auth, AuthError } from "../Auth.ts"
import { MobilePushError, MobilePushService } from "../MobilePushService.ts"
import {
  declareRoute,
  MOBILE_PUSH_ROUTE_AUTH_SPECS,
  MOBILE_PUSH_ROUTE_SPECS
} from "./routeAuth.ts"

export { MOBILE_PUSH_ROUTE_SPECS }

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

const decodeBody = <A>(
  schema: Schema.Codec<A, unknown, never, never>,
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<A, MobilePushError> =>
  req.json.pipe(
    Effect.flatMap((raw) =>
      Effect.try({
        try: () => Schema.decodeUnknownSync(schema)(raw),
        catch: () => new MobilePushError("Invalid request payload.", 400, "invalid_input")
      })
    ),
    Effect.catch((err) =>
      err instanceof MobilePushError
        ? Effect.fail(err)
        : Effect.fail(new MobilePushError("Invalid JSON request body.", 400, "invalid_input"))
    )
  )

const mapError = (err: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
  }
  if (err instanceof MobilePushError) {
    return jsonResponse({ error: err.message, code: err.code }, err.status)
  }
  return jsonResponse({ error: "Internal mobile push error.", code: "internal_error" }, 500)
}

export const MobilePushRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const pushService = yield* MobilePushService

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

    return [
      declareRoute(MOBILE_PUSH_ROUTE_AUTH_SPECS.listDevices, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const settings = yield* pushService.getSettings(principal.accountId)
          return yield* jsonResponse(settings, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(MOBILE_PUSH_ROUTE_AUTH_SPECS.registerDevice, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeBody(RegisterMobilePushDeviceRequest, req)
          const device = yield* pushService.registerDevice(principal.accountId, body)
          return yield* jsonResponse({ ok: true, device }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(MOBILE_PUSH_ROUTE_AUTH_SPECS.rotateTokens, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const deviceId = (params["deviceId"] ?? "").trim()
          if (deviceId.length === 0 || deviceId.length > 160) {
            return yield* Effect.fail(
              new MobilePushError("Invalid deviceId.", 400, "invalid_input")
            )
          }
          const body = yield* decodeBody(RotateMobilePushTokensRequest, req)
          const device = yield* pushService.rotateTokens(principal.accountId, deviceId, body)
          return yield* jsonResponse({ ok: true, device }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(MOBILE_PUSH_ROUTE_AUTH_SPECS.unregisterDevice, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const deviceId = (params["deviceId"] ?? "").trim()
          if (deviceId.length === 0 || deviceId.length > 160) {
            return yield* Effect.fail(
              new MobilePushError("Invalid deviceId.", 400, "invalid_input")
            )
          }
          const res = yield* pushService.unregisterDevice(principal.accountId, deviceId)
          return yield* jsonResponse({ ok: true, deviceId, removed: res.removed }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(MOBILE_PUSH_ROUTE_AUTH_SPECS.getPreferences, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const settings = yield* pushService.getSettings(principal.accountId)
          return yield* jsonResponse(
            {
              preferences: settings.preferences,
              devices: settings.devices,
              updatedAtMs: settings.updatedAtMs
            },
            200
          )
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(MOBILE_PUSH_ROUTE_AUTH_SPECS.updatePreferences, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const raw = yield* req.json.pipe(
            Effect.catch(() =>
              Effect.fail(new MobilePushError("Invalid JSON request body.", 400, "invalid_input"))
            )
          )
          // Support both `{ deviceId?, preferences: { ... } }` and direct flat preference patches
          const hasWrapped =
            raw !== null &&
            typeof raw === "object" &&
            !Array.isArray(raw) &&
            "preferences" in (raw as Record<string, unknown>)

          const parsed = hasWrapped
            ? yield* Schema.decodeUnknownEffect(UpdateMobilePushPreferencesRequest)(raw).pipe(
                Effect.mapError(
                  () =>
                    new MobilePushError(
                      "Invalid notification preferences payload.",
                      400,
                      "invalid_input"
                    )
                )
              )
            : {
                deviceId: undefined,
                preferences: yield* Schema.decodeUnknownEffect(NotificationPreferencesPatch)(
                  raw
                ).pipe(
                  Effect.mapError(
                    () =>
                      new MobilePushError(
                        "Invalid notification preferences payload.",
                        400,
                        "invalid_input"
                      )
                  )
                )
              }

          const updated = yield* pushService.updatePreferences(principal.accountId, parsed)
          return yield* jsonResponse({ ok: true, ...updated }, 200)
        }).pipe(Effect.catch(mapError))
      )
    ]
  })
)
