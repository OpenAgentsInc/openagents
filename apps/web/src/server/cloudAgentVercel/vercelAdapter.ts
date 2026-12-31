/**
 * Boutique Effect `4.2.0` -> Vercel Functions Web `Request`/`Response` Adapter.
 *
 * Bridges standard `effect/http` (`HttpRouter`, `HttpServer.layerServices`) layers
 * directly onto Vercel Fluid Compute Web Fetch handlers (`GET`, `POST`, `PUT`,
 * `PATCH`, `DELETE`, `OPTIONS`) with zero custom web-framework dependency.
 */
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http"

export interface VercelWebMethodHandlers {
  readonly handler: (request: Request) => Promise<Response>
  readonly GET: (request: Request) => Promise<Response>
  readonly POST: (request: Request) => Promise<Response>
  readonly PUT: (request: Request) => Promise<Response>
  readonly PATCH: (request: Request) => Promise<Response>
  readonly DELETE: (request: Request) => Promise<Response>
  readonly OPTIONS: (request: Request) => Promise<Response>
}

export interface VercelEffectHttpHandle extends VercelWebMethodHandlers {
  readonly dispose: () => Promise<void>
}

/**
 * Wraps any Web `Request -> Promise<Response>` handler into standard Vercel
 * Functions named HTTP verb exports.
 */
export function createVercelWebHandlers(
  resolveHandler: () => (request: Request) => Promise<Response>
): VercelWebMethodHandlers {
  const dispatch = async (request: Request): Promise<Response> => resolveHandler()(request)
  return {
    handler: dispatch,
    GET: dispatch,
    POST: dispatch,
    PUT: dispatch,
    PATCH: dispatch,
    DELETE: dispatch,
    OPTIONS: dispatch
  }
}

/**
 * Compiles a standard Effect `4.2.0` `HttpRouter` `Layer` into a Vercel Functions
 * Web `Request`/`Response` handler using `HttpRouter.toWebHandler` + `HttpServer.layerServices`.
 */
export function createVercelEffectHttpHandler<E>(
  routesLayer: Layer.Layer<never, E, HttpRouter.HttpRouter>
): VercelEffectHttpHandle {
  const fullLayer = routesLayer.pipe(Layer.provide(HttpServer.layerServices))
  const web = HttpRouter.toWebHandler(fullLayer)
  const dispatch = (request: Request): Promise<Response> => web.handler(request)
  return {
    handler: dispatch,
    GET: dispatch,
    POST: dispatch,
    PUT: dispatch,
    PATCH: dispatch,
    DELETE: dispatch,
    OPTIONS: dispatch,
    dispose: () => web.dispose()
  }
}

/**
 * Convenience helper for building a standard boutique Effect `4.2.0` JSON health
 * route layer compatible with `createVercelEffectHttpHandler`.
 */
export function makeVercelHealthRouteLayer(options: {
  readonly path: `/${string}`
  readonly service: string
  readonly version?: string | undefined
}) {
  return HttpRouter.add(
    "GET",
    options.path,
    Effect.gen(function* () {
      return yield* HttpServerResponse.json(
        {
          ok: true,
          service: options.service,
          ...(options.version ? { version: options.version } : {}),
          runtime: "vercel-fluid-compute"
        },
        {
          status: 200,
          headers: { "cache-control": "no-store" }
        }
      ).pipe(Effect.orDie)
    })
  )
}
