/**
 * Unified Daemon Auth, Device-Flow, Magic-Code & BYOK Control Plane (`/api/auth/*`)
 * (`#15120`, Epic `#15128`).
 *
 * Pure Effect v4 service & HTTP route handlers (`0` interior `Effect.run*` calls,
 * `0` hardcoded remote hostnames, `0` static credential persistence imports so
 * `--local` bundles pass `verify:purity` with zero forbidden bytes).
 *
 * Mounted strictly under `/api/auth/*` — never intercepts `/auth/session` or `/auth/connect/*`.
 */
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import { HttpEffect, HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import {
  AuthAttemptSnapshot,
  AuthByokRequest,
  AuthByokResponse,
  AuthCloudKeyRequest,
  AuthCloudKeyResponse,
  AuthCloudStartRequest,
  AuthCloudStartResponse,
  AuthConfirmModelRequest,
  AuthConfirmModelResponse,
  AuthCustomProbeRequest,
  AuthCustomProbeResponse,
  AuthLogoutRequest,
  AuthLogoutResponse,
  AuthMagicStartRequest,
  AuthMagicStartResponse,
  AuthMagicVerifyRequest,
  AuthMagicVerifyResponse,
  AuthProvidersResponse,
  SetupAuthControlError,
  SetupAuthControlPort,
  SetupLocalModelsPort,
  type SetupAuthControlAdapter
} from "../protocol/setupAuthSchemas.ts"
import { EventFeed, makeEventFeedLayer, type EventFeedShape } from "./eventFeed.ts"
import type { ExternalHarnessCatalog } from "./externalHarnessCatalog.ts"
import {
  SetupControlService,
  authorizeSetupOrAuthRequestEffect,
  decodeOptionalJsonRequestEffect,
  handleSetupRoutesEffect,
  makeLocalOnlySetupAuthControlLayer,
  makeSetupControlServiceLayer,
  mapSetupControlErrorResponse,
  scrubSetupWireMessage,
  setupJsonResponse,
  type HandleSetupRoutesOptions,
  type MakeSetupControlServiceOptions,
  type SetupControlServiceShape,
  type SetupRouteGuardOptions
} from "./setupRoutes.ts"

export interface AuthSetupControlServiceShape {
  readonly listProviders: () => Effect.Effect<AuthProvidersResponse, SetupAuthControlError>
  readonly startCloudAuth: (
    request: AuthCloudStartRequest
  ) => Effect.Effect<AuthCloudStartResponse, SetupAuthControlError>
  readonly getCloudAttempt: (
    attemptId: string
  ) => Effect.Effect<AuthAttemptSnapshot | null, SetupAuthControlError>
  readonly startMagicAuth: (
    request: AuthMagicStartRequest
  ) => Effect.Effect<AuthMagicStartResponse, SetupAuthControlError>
  readonly verifyMagicAuth: (
    request: AuthMagicVerifyRequest
  ) => Effect.Effect<AuthMagicVerifyResponse, SetupAuthControlError>
  readonly saveCloudKey: (
    request: AuthCloudKeyRequest
  ) => Effect.Effect<AuthCloudKeyResponse, SetupAuthControlError>
  readonly saveByokKey: (
    request: AuthByokRequest
  ) => Effect.Effect<AuthByokResponse, SetupAuthControlError>
  readonly probeCustomEndpoint: (
    request: AuthCustomProbeRequest
  ) => Effect.Effect<AuthCustomProbeResponse, SetupAuthControlError>
  readonly confirmModel: (
    request: AuthConfirmModelRequest
  ) => Effect.Effect<AuthConfirmModelResponse, SetupAuthControlError>
  readonly logout: (
    request: AuthLogoutRequest
  ) => Effect.Effect<AuthLogoutResponse, SetupAuthControlError>
  readonly notifyAttemptTransition: (
    attempt: AuthAttemptSnapshot
  ) => Effect.Effect<void>
}

export class AuthSetupControlService extends Context.Service<
  AuthSetupControlService,
  AuthSetupControlServiceShape
>()("@openagentsinc/agent/server/AuthSetupControlService") {}

function sanitizeAttemptForEventFeed(
  attempt: AuthAttemptSnapshot
): Readonly<Record<string, unknown>> {
  const safeSnapshot: AuthAttemptSnapshot = {
    ...attempt,
    ...(attempt.errorMessage !== undefined && attempt.errorMessage !== null
      ? { errorMessage: scrubSetupWireMessage(attempt.errorMessage) }
      : {})
  }
  return Schema.encodeSync(AuthAttemptSnapshot)(safeSnapshot) as Readonly<
    Record<string, unknown>
  >
}

export const makeAuthSetupControlService = Effect.fn(
  "PsionicServer.AuthSetupControlService.make"
)(function* () {
  const authAdapter = yield* SetupAuthControlPort
  const setupControl = yield* SetupControlService
  const feed = yield* EventFeed

  const publishedAttemptKeys = new Map<string, string>()

  const publishAttemptIfChanged = (attempt: AuthAttemptSnapshot): Effect.Effect<void> =>
    Effect.gen(function* () {
      const stateKey = `${attempt.status}:${attempt.updatedAtMs}`
      if (publishedAttemptKeys.get(attempt.attemptId) === stateKey) {
        return
      }
      if (publishedAttemptKeys.size >= 128) {
        const firstKey = publishedAttemptKeys.keys().next().value
        if (firstKey !== undefined) publishedAttemptKeys.delete(firstKey)
      }
      publishedAttemptKeys.set(attempt.attemptId, stateKey)
      yield* feed.publish({
        type: "auth.attempt",
        data: sanitizeAttemptForEventFeed(attempt)
      })
      if (attempt.status === "success") {
        yield* setupControl.emitSetupUpdated().pipe(Effect.ignore)
      }
    })

  const listProviders = Effect.fn("PsionicServer.AuthSetupControlService.listProviders")(
    function* () {
      const [rawProviders, status] = yield* Effect.all(
        [authAdapter.listProviders(), setupControl.getStatus()],
        { concurrency: 2 }
      )
      const localConfigured =
        status.local.installedPackIds.length > 0 || status.local.zeratulStack.s2Loaded
      const providers = rawProviders.map((prov) =>
        prov.kind === "local" ? { ...prov, configured: prov.configured || localConfigured } : prov
      )
      return { providers } satisfies AuthProvidersResponse
    }
  )

  const startCloudAuth = Effect.fn("PsionicServer.AuthSetupControlService.startCloudAuth")(
    function* (request: AuthCloudStartRequest) {
      const started = yield* authAdapter.startCloudAuth(request)
      const snap = yield* authAdapter.getCloudAuthAttempt(started.attemptId)
      if (snap) {
        yield* publishAttemptIfChanged(snap)
      }
      return started
    }
  )

  const getCloudAttempt = Effect.fn("PsionicServer.AuthSetupControlService.getCloudAttempt")(
    function* (attemptId: string) {
      const snap = yield* authAdapter.getCloudAuthAttempt(attemptId)
      if (snap) {
        yield* publishAttemptIfChanged(snap)
      }
      return snap
    }
  )

  const startMagicAuth = Effect.fn("PsionicServer.AuthSetupControlService.startMagicAuth")(
    function* (request: AuthMagicStartRequest) {
      const started = yield* authAdapter.startMagicEmailAuth(request)
      const snap = yield* authAdapter.getCloudAuthAttempt(started.attemptId)
      if (snap) {
        yield* publishAttemptIfChanged(snap)
      }
      return started
    }
  )

  const verifyMagicAuth = Effect.fn("PsionicServer.AuthSetupControlService.verifyMagicAuth")(
    function* (request: AuthMagicVerifyRequest) {
      const verified = yield* authAdapter.verifyMagicEmailAuth(request)
      yield* publishAttemptIfChanged(verified.attempt)
      yield* setupControl.emitSetupUpdated()
      return verified
    }
  )

  const saveCloudKey = Effect.fn("PsionicServer.AuthSetupControlService.saveCloudKey")(
    function* (request: AuthCloudKeyRequest) {
      const runtimeCheck = yield* authAdapter.saveCloudApiKey(request)
      const status = yield* setupControl.emitSetupUpdated()
      return {
        ok: runtimeCheck.ok,
        runtimeCheck,
        status
      } satisfies AuthCloudKeyResponse
    }
  )

  const saveByokKey = Effect.fn("PsionicServer.AuthSetupControlService.saveByokKey")(
    function* (request: AuthByokRequest) {
      const runtimeCheck = yield* authAdapter.saveByokCredential(request)
      const status = yield* setupControl.emitSetupUpdated()
      return {
        ok: runtimeCheck.ok,
        runtimeCheck,
        status
      } satisfies AuthByokResponse
    }
  )

  const probeCustomEndpoint = Effect.fn(
    "PsionicServer.AuthSetupControlService.probeCustomEndpoint"
  )(function* (request: AuthCustomProbeRequest) {
    return yield* authAdapter.probeCustomEndpoint(request)
  })

  const confirmModel = Effect.fn("PsionicServer.AuthSetupControlService.confirmModel")(
    function* (request: AuthConfirmModelRequest) {
      const cleanProvider = request.provider.trim()
      const cleanModel = request.model.trim()
      if (!cleanProvider || !cleanModel) {
        return yield* new SetupAuthControlError({
          code: "invalid_model_selection",
          message: "Both provider and model must be non-empty.",
          status: 400
        })
      }
      yield* authAdapter.writePreferencesPatch({
        mode: request.mode,
        provider: cleanProvider,
        model: cleanModel,
        onboardingCompleted: true,
        firstRunSkipped: false,
        hybridOffload: request.hybridOffload ?? request.mode === "hybrid"
      })
      const status = yield* setupControl.emitSetupUpdated()
      return {
        ok: true,
        status
      } satisfies AuthConfirmModelResponse
    }
  )

  const logout = Effect.fn("PsionicServer.AuthSetupControlService.logout")(function* (
    request: AuthLogoutRequest
  ) {
    yield* authAdapter.logout(request)
    const status = yield* setupControl.emitSetupUpdated()
    return {
      ok: true,
      status
    } satisfies AuthLogoutResponse
  })

  return AuthSetupControlService.of({
    listProviders,
    startCloudAuth,
    getCloudAttempt,
    startMagicAuth,
    verifyMagicAuth,
    saveCloudKey,
    saveByokKey,
    probeCustomEndpoint,
    confirmModel,
    logout,
    notifyAttemptTransition: publishAttemptIfChanged
  })
})

export const makeAuthSetupControlServiceLayer = (): Layer.Layer<
  AuthSetupControlService,
  never,
  SetupAuthControlPort | SetupLocalModelsPort | SetupControlService | EventFeed
> => Layer.effect(AuthSetupControlService, makeAuthSetupControlService())

function decodeAttemptIdSegment(rawSegment: string): string | null {
  try {
    const decoded = decodeURIComponent(rawSegment).trim()
    if (!decoded || decoded.includes("/") || decoded.includes("\0")) {
      return null
    }
    return decoded
  } catch (err) {
    void err
    return null
  }
}

export const handleAuthSetupRoutesEffect = (
  options: HandleSetupRoutesOptions = {}
): Effect.Effect<
  HttpServerResponse.HttpServerResponse | null,
  never,
  HttpServerRequest.HttpServerRequest | AuthSetupControlService
> =>
  Effect.gen(function* () {
    const req = yield* HttpServerRequest.HttpServerRequest
    const pathname =
      options.pathname ?? new URL(req.url, "http://localhost").pathname

    if (pathname !== "/api/auth" && !pathname.startsWith("/api/auth/")) {
      return null
    }

    const cors = options.corsHeaders
    const authz = yield* authorizeSetupOrAuthRequestEffect(req, options, {
      allowPairedRemote: false
    })
    if (!authz.ok) return authz.response

    const authSvc = yield* AuthSetupControlService

    if (pathname === "/api/auth/providers" && req.method === "GET") {
      const exit = yield* Effect.result(authSvc.listProviders())
      if (exit._tag === "Failure") {
        return mapSetupControlErrorResponse(exit.failure, cors)
      }
      return setupJsonResponse(
        Schema.encodeSync(AuthProvidersResponse)(exit.success),
        200,
        cors
      )
    }

    if (pathname === "/api/auth/cloud/start" && req.method === "POST") {
      const body = yield* decodeOptionalJsonRequestEffect(req, AuthCloudStartRequest)
      if (!body.ok) {
        return setupJsonResponse(
          {
            _tag: "InvalidRequestError",
            code: "invalid_request",
            message: body.message
          },
          400,
          cors
        )
      }
      const exit = yield* Effect.result(authSvc.startCloudAuth(body.value))
      if (exit._tag === "Failure") {
        return mapSetupControlErrorResponse(exit.failure, cors)
      }
      return setupJsonResponse(
        Schema.encodeSync(AuthCloudStartResponse)(exit.success),
        200,
        cors
      )
    }

    const attemptPrefix = "/api/auth/cloud/attempts/"
    if (pathname.startsWith(attemptPrefix) && req.method === "GET") {
      const attemptId = decodeAttemptIdSegment(pathname.slice(attemptPrefix.length))
      if (!attemptId) {
        return setupJsonResponse(
          {
            _tag: "InvalidRequestError",
            code: "invalid_attempt_id",
            message: "Invalid attempt identifier."
          },
          400,
          cors
        )
      }
      const exit = yield* Effect.result(authSvc.getCloudAttempt(attemptId))
      if (exit._tag === "Failure") {
        return mapSetupControlErrorResponse(exit.failure, cors)
      }
      if (!exit.success) {
        return setupJsonResponse(
          {
            _tag: "NotFoundError",
            code: "attempt_not_found",
            message: "Authentication attempt not found."
          },
          404,
          cors
        )
      }
      return setupJsonResponse(
        Schema.encodeSync(AuthAttemptSnapshot)(exit.success),
        200,
        cors
      )
    }

    if (pathname === "/api/auth/cloud/magic/start" && req.method === "POST") {
      const body = yield* decodeOptionalJsonRequestEffect(req, AuthMagicStartRequest)
      if (!body.ok) {
        return setupJsonResponse(
          {
            _tag: "InvalidRequestError",
            code: "invalid_request",
            message: body.message
          },
          400,
          cors
        )
      }
      const exit = yield* Effect.result(authSvc.startMagicAuth(body.value))
      if (exit._tag === "Failure") {
        return mapSetupControlErrorResponse(exit.failure, cors)
      }
      return setupJsonResponse(
        Schema.encodeSync(AuthMagicStartResponse)(exit.success),
        200,
        cors
      )
    }

    if (pathname === "/api/auth/cloud/magic/verify" && req.method === "POST") {
      const body = yield* decodeOptionalJsonRequestEffect(req, AuthMagicVerifyRequest)
      if (!body.ok) {
        return setupJsonResponse(
          {
            _tag: "InvalidRequestError",
            code: "invalid_request",
            message: body.message
          },
          400,
          cors
        )
      }
      const exit = yield* Effect.result(authSvc.verifyMagicAuth(body.value))
      if (exit._tag === "Failure") {
        return mapSetupControlErrorResponse(exit.failure, cors)
      }
      return setupJsonResponse(
        Schema.encodeSync(AuthMagicVerifyResponse)(exit.success),
        200,
        cors
      )
    }

    if (pathname === "/api/auth/cloud/key" && req.method === "POST") {
      const body = yield* decodeOptionalJsonRequestEffect(req, AuthCloudKeyRequest)
      if (!body.ok) {
        return setupJsonResponse(
          {
            _tag: "InvalidRequestError",
            code: "invalid_request",
            message: body.message
          },
          400,
          cors
        )
      }
      const exit = yield* Effect.result(authSvc.saveCloudKey(body.value))
      if (exit._tag === "Failure") {
        return mapSetupControlErrorResponse(exit.failure, cors)
      }
      return setupJsonResponse(
        Schema.encodeSync(AuthCloudKeyResponse)(exit.success),
        200,
        cors
      )
    }

    if (pathname === "/api/auth/byok" && req.method === "POST") {
      const body = yield* decodeOptionalJsonRequestEffect(req, AuthByokRequest)
      if (!body.ok) {
        return setupJsonResponse(
          {
            _tag: "InvalidRequestError",
            code: "invalid_request",
            message: body.message
          },
          400,
          cors
        )
      }
      const exit = yield* Effect.result(authSvc.saveByokKey(body.value))
      if (exit._tag === "Failure") {
        return mapSetupControlErrorResponse(exit.failure, cors)
      }
      return setupJsonResponse(
        Schema.encodeSync(AuthByokResponse)(exit.success),
        200,
        cors
      )
    }

    if (pathname === "/api/auth/custom-probe" && req.method === "POST") {
      const body = yield* decodeOptionalJsonRequestEffect(req, AuthCustomProbeRequest)
      if (!body.ok) {
        return setupJsonResponse(
          {
            _tag: "InvalidRequestError",
            code: "invalid_request",
            message: body.message
          },
          400,
          cors
        )
      }
      const exit = yield* Effect.result(authSvc.probeCustomEndpoint(body.value))
      if (exit._tag === "Failure") {
        return mapSetupControlErrorResponse(exit.failure, cors)
      }
      return setupJsonResponse(
        Schema.encodeSync(AuthCustomProbeResponse)(exit.success),
        200,
        cors
      )
    }

    if (pathname === "/api/auth/confirm-model" && req.method === "POST") {
      const body = yield* decodeOptionalJsonRequestEffect(req, AuthConfirmModelRequest)
      if (!body.ok) {
        return setupJsonResponse(
          {
            _tag: "InvalidRequestError",
            code: "invalid_request",
            message: body.message
          },
          400,
          cors
        )
      }
      const exit = yield* Effect.result(authSvc.confirmModel(body.value))
      if (exit._tag === "Failure") {
        return mapSetupControlErrorResponse(exit.failure, cors)
      }
      return setupJsonResponse(
        Schema.encodeSync(AuthConfirmModelResponse)(exit.success),
        200,
        cors
      )
    }

    if (pathname === "/api/auth/logout" && req.method === "POST") {
      const body = yield* decodeOptionalJsonRequestEffect(req, AuthLogoutRequest)
      if (!body.ok) {
        return setupJsonResponse(
          {
            _tag: "InvalidRequestError",
            code: "invalid_request",
            message: body.message
          },
          400,
          cors
        )
      }
      const exit = yield* Effect.result(authSvc.logout(body.value))
      if (exit._tag === "Failure") {
        return mapSetupControlErrorResponse(exit.failure, cors)
      }
      return setupJsonResponse(
        Schema.encodeSync(AuthLogoutResponse)(exit.success),
        200,
        cors
      )
    }

    return setupJsonResponse(
      {
        _tag: "NotFoundError",
        message: `Unknown auth endpoint: ${req.method} ${pathname}`
      },
      404,
      cors
    )
  })

/**
 * Unified pre-router dispatcher for `/api/setup/*` and `/api/auth/*` ready for
 * direct mounting inside `ServerFetch` (`packages/agent/src/server/fetch.ts`).
 */
export const handleSetupAndAuthRoutesEffect = (
  options: HandleSetupRoutesOptions = {}
): Effect.Effect<
  HttpServerResponse.HttpServerResponse | null,
  never,
  HttpServerRequest.HttpServerRequest | SetupControlService | AuthSetupControlService
> =>
  Effect.gen(function* () {
    const setupRes = yield* handleSetupRoutesEffect(options)
    if (setupRes !== null) return setupRes
    return yield* handleAuthSetupRoutesEffect(options)
  })

export const makeAuthSetupHttpRoutesLayer = (
  options: SetupRouteGuardOptions = {}
) =>
  HttpRouter.addAll([
    HttpRouter.route("GET", "/api/auth/providers", () =>
      handleAuthSetupRoutesEffect({ ...options, pathname: "/api/auth/providers" }).pipe(
        Effect.map((res) => res ?? setupJsonResponse({ _tag: "NotFoundError" }, 404))
      )
    ),
    HttpRouter.route("POST", "/api/auth/cloud/start", () =>
      handleAuthSetupRoutesEffect({ ...options, pathname: "/api/auth/cloud/start" }).pipe(
        Effect.map((res) => res ?? setupJsonResponse({ _tag: "NotFoundError" }, 404))
      )
    ),
    HttpRouter.route("GET", "/api/auth/cloud/attempts/:id", () =>
      handleAuthSetupRoutesEffect(options).pipe(
        Effect.map((res) => res ?? setupJsonResponse({ _tag: "NotFoundError" }, 404))
      )
    ),
    HttpRouter.route("POST", "/api/auth/cloud/magic/start", () =>
      handleAuthSetupRoutesEffect({ ...options, pathname: "/api/auth/cloud/magic/start" }).pipe(
        Effect.map((res) => res ?? setupJsonResponse({ _tag: "NotFoundError" }, 404))
      )
    ),
    HttpRouter.route("POST", "/api/auth/cloud/magic/verify", () =>
      handleAuthSetupRoutesEffect({ ...options, pathname: "/api/auth/cloud/magic/verify" }).pipe(
        Effect.map((res) => res ?? setupJsonResponse({ _tag: "NotFoundError" }, 404))
      )
    ),
    HttpRouter.route("POST", "/api/auth/cloud/key", () =>
      handleAuthSetupRoutesEffect({ ...options, pathname: "/api/auth/cloud/key" }).pipe(
        Effect.map((res) => res ?? setupJsonResponse({ _tag: "NotFoundError" }, 404))
      )
    ),
    HttpRouter.route("POST", "/api/auth/byok", () =>
      handleAuthSetupRoutesEffect({ ...options, pathname: "/api/auth/byok" }).pipe(
        Effect.map((res) => res ?? setupJsonResponse({ _tag: "NotFoundError" }, 404))
      )
    ),
    HttpRouter.route("POST", "/api/auth/custom-probe", () =>
      handleAuthSetupRoutesEffect({ ...options, pathname: "/api/auth/custom-probe" }).pipe(
        Effect.map((res) => res ?? setupJsonResponse({ _tag: "NotFoundError" }, 404))
      )
    ),
    HttpRouter.route("POST", "/api/auth/confirm-model", () =>
      handleAuthSetupRoutesEffect({ ...options, pathname: "/api/auth/confirm-model" }).pipe(
        Effect.map((res) => res ?? setupJsonResponse({ _tag: "NotFoundError" }, 404))
      )
    ),
    HttpRouter.route("POST", "/api/auth/logout", () =>
      handleAuthSetupRoutesEffect({ ...options, pathname: "/api/auth/logout" }).pipe(
        Effect.map((res) => res ?? setupJsonResponse({ _tag: "NotFoundError" }, 404))
      )
    )
  ])

export interface MakeSetupAndAuthLayerOptions extends MakeSetupControlServiceOptions {
  readonly setupAuthAdapter?: SetupAuthControlAdapter | undefined
  readonly homeDir?: string | undefined
}

export const makeSetupAndAuthControlLayer = (
  options: MakeSetupAndAuthLayerOptions = {}
): Layer.Layer<
  SetupControlService | AuthSetupControlService,
  never,
  SetupLocalModelsPort | EventFeed
> => {
  const adapterLayer = options.setupAuthAdapter
    ? Layer.succeed(SetupAuthControlPort, options.setupAuthAdapter)
    : makeLocalOnlySetupAuthControlLayer(
        options.homeDir !== undefined ? { homeDir: options.homeDir } : undefined
      )
  const setupLayer = makeSetupControlServiceLayer(options).pipe(
    Layer.provide(adapterLayer)
  )
  const authLayer = makeAuthSetupControlServiceLayer().pipe(
    Layer.provide(Layer.mergeAll(adapterLayer, setupLayer))
  )
  return Layer.mergeAll(setupLayer, authLayer)
}

export interface StandaloneSetupAndAuthHandlerOptions
  extends MakeSetupAndAuthLayerOptions,
    SetupRouteGuardOptions {
  readonly localModelsLayer: Layer.Layer<SetupLocalModelsPort>
  readonly externalCatalog?: ExternalHarnessCatalog | undefined
}

export interface StandaloneSetupAndAuthHandle {
  readonly handler: (request: Request) => Promise<Response>
  readonly feed: EventFeedShape
  readonly setupService: SetupControlServiceShape
  readonly authService: AuthSetupControlServiceShape
}

export const makeStandaloneSetupAndAuthHandler = Effect.fn(
  "PsionicServer.SetupAndAuth.makeStandaloneHandler"
)(function* (options: StandaloneSetupAndAuthHandlerOptions) {
  const feedLayer = makeEventFeedLayer()
  const controlLayer = makeSetupAndAuthControlLayer(options).pipe(
    Layer.provideMerge(
      Layer.mergeAll(feedLayer, options.localModelsLayer, HttpServer.layerServices)
    )
  )
  const ctx = yield* Layer.build(controlLayer)
  const feed = Context.get(ctx, EventFeed)
  const setupService = Context.get(ctx, SetupControlService)
  const authService = Context.get(ctx, AuthSetupControlService)

  const appEffect = Effect.gen(function* () {
    const res = yield* handleSetupAndAuthRoutesEffect(options)
    if (res !== null) return res
    return setupJsonResponse({ _tag: "NotFoundError", message: "Route not found" }, 404)
  }).pipe(Effect.interruptible)

  const handler = appEffect.pipe(HttpEffect.toWebHandlerWith(ctx))
  return {
    handler,
    feed,
    setupService,
    authService
  }
})
