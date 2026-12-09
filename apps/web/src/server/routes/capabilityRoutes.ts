import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  AdmitCapabilityHttpRequest,
  DraftCapabilityRequest,
  ExecuteCapabilityHttpRequest,
  RunCapabilityEvalRequest
} from "@openagentsinc/shared/capability-grants.ts"
import {
  DetectMissingCapabilityRequest,
  DraftPluginHttpRequest,
  QuarantinePluginHttpRequest,
  RegisterPluginHttpRequest
} from "@openagentsinc/shared/test-time-capabilities.ts"
import { Auth, AuthError } from "../Auth.ts"
import {
  TestTimeCapabilityError,
  TestTimeCapabilityService
} from "../TestTimeCapabilityService.ts"
import {
  CAPABILITY_ROUTE_AUTH_SPECS,
  CAPABILITY_ROUTE_SPECS,
  declareRoute
} from "./routeAuth.ts"

export { CAPABILITY_ROUTE_SPECS }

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
): Effect.Effect<S["Type"], TestTimeCapabilityError> =>
  req.json.pipe(
    Effect.mapError(
      () =>
        new TestTimeCapabilityError({
          code: "invalid_input",
          message: "Invalid JSON request body.",
          status: 400
        })
    ),
    Effect.flatMap((raw) =>
      Schema.decodeUnknownEffect(schema)(raw).pipe(
        Effect.mapError(
          (err) =>
            new TestTimeCapabilityError({
              code: "invalid_input",
              message: `Invalid capability payload: ${String(err)}`,
              status: 400
            })
        )
      )
    )
  )

const mapCapabilityError = (
  err: unknown
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
  }
  if (err instanceof TestTimeCapabilityError) {
    return jsonResponse(
      {
        error: err.message,
        code: err.code,
        ...(err.effect !== undefined ? { effect: err.effect } : {})
      },
      err.status
    )
  }
  return jsonResponse({ error: "Internal capability service error.", code: "internal_error" }, 500)
}

const readCapabilityIdParam = Effect.gen(function*() {
  const params = yield* HttpRouter.params
  const raw = (params["id"] ?? "").trim()
  let decoded = raw
  try {
    decoded = decodeURIComponent(raw).trim()
  } catch {
    return yield* Effect.fail(
      new TestTimeCapabilityError({
        code: "invalid_input",
        message: "Malformed capability id.",
        status: 400
      })
    )
  }
  if (decoded.length === 0 || decoded.length > 160) {
    return yield* Effect.fail(
      new TestTimeCapabilityError({
        code: "invalid_input",
        message: "Invalid capability id.",
        status: 400
      })
    )
  }
  return decoded
})

export const CapabilityRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const capabilities = yield* TestTimeCapabilityService

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

    return [
      declareRoute(CAPABILITY_ROUTE_AUTH_SPECS.listCapabilities, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const items = yield* capabilities.listCapabilities(principal.accountId)
          return yield* jsonResponse({
            capabilities: items,
            count: items.length
          })
        }).pipe(Effect.catch(mapCapabilityError))
      ),

      // Declared BEFORE `/api/capabilities/:id*` routes so static prefixes are never captured as `:id`.
      declareRoute(CAPABILITY_ROUTE_AUTH_SPECS.listVerifiedPlugins, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const plugins = yield* capabilities.listVerifiedPlugins(principal.accountId)
          return yield* jsonResponse({ plugins, count: plugins.length })
        }).pipe(Effect.catch(mapCapabilityError))
      ),

      declareRoute(CAPABILITY_ROUTE_AUTH_SPECS.detectMissingCapability, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonBody(req, DetectMissingCapabilityRequest)
          const detection = yield* capabilities.detectMissingCapability({
            ...body,
            accountId: body.accountId ?? principal.accountId
          })
          return yield* jsonResponse({ ok: true, detection })
        }).pipe(Effect.catch(mapCapabilityError))
      ),

      declareRoute(CAPABILITY_ROUTE_AUTH_SPECS.draftSynthesizedPlugin, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonBody(req, DraftPluginHttpRequest)
          const draft = yield* capabilities.draftPluginAndEvals(
            {
              ...body.request,
              accountId: body.request.accountId ?? principal.accountId
            },
            body.userGuidance
          )
          return yield* jsonResponse({ ok: true, draft }, 201)
        }).pipe(Effect.catch(mapCapabilityError))
      ),

      declareRoute(CAPABILITY_ROUTE_AUTH_SPECS.quarantineSynthesizedPlugin, (req) =>
        Effect.gen(function*() {
          yield* authenticate(req)
          const body = yield* readJsonBody(req, QuarantinePluginHttpRequest)
          const quarantined = yield* capabilities.runPluginEvalsAndQuarantine(body.draft)
          return yield* jsonResponse({
            ok: quarantined.quarantineReceipt?.passed === true,
            manifest: quarantined,
            quarantineReceipt: quarantined.quarantineReceipt
          })
        }).pipe(Effect.catch(mapCapabilityError))
      ),

      declareRoute(CAPABILITY_ROUTE_AUTH_SPECS.registerVerifiedPlugin, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonBody(req, RegisterPluginHttpRequest)
          const registered = yield* capabilities.registerVerifiedPlugin(body.manifest, {
            accountId: principal.accountId,
            ...(body.scope !== undefined ? { scope: body.scope } : {})
          })
          return yield* jsonResponse({ ok: true, plugin: registered }, 201)
        }).pipe(Effect.catch(mapCapabilityError))
      ),

      declareRoute(CAPABILITY_ROUTE_AUTH_SPECS.draftCapability, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonBody(req, DraftCapabilityRequest)
          const drafted = yield* capabilities.draftCapability(principal.accountId, body)
          return yield* jsonResponse({ ok: true, capability: drafted }, 201)
        }).pipe(Effect.catch(mapCapabilityError))
      ),

      declareRoute(CAPABILITY_ROUTE_AUTH_SPECS.evalCapability, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const capabilityId = yield* readCapabilityIdParam
          const body = yield* readJsonBody(req, RunCapabilityEvalRequest).pipe(
            Effect.orElseSucceed(() => ({}))
          )
          const evalRun = yield* capabilities.runCapabilityEvals(
            principal.accountId,
            capabilityId,
            body
          )
          return yield* jsonResponse({ ok: evalRun.passed, evalRun })
        }).pipe(Effect.catch(mapCapabilityError))
      ),

      declareRoute(CAPABILITY_ROUTE_AUTH_SPECS.admitCapability, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const capabilityId = yield* readCapabilityIdParam
          const body = yield* readJsonBody(req, AdmitCapabilityHttpRequest)

          if (body.action === "request") {
            const admissionRequest = yield* capabilities.requestOperationalAdmission(
              principal.accountId,
              capabilityId,
              body.requestedEffects,
              body.scope
            )
            return yield* jsonResponse({ ok: true, admissionRequest })
          }

          if (body.action === "reject") {
            const admissionRequest = yield* capabilities.rejectOperationalAdmission(
              principal.accountId,
              capabilityId,
              body.requestId,
              body.reason
            )
            return yield* jsonResponse({ ok: true, admissionRequest })
          }

          const approvedEffects = body.approvedEffects ?? body.requestedEffects
          if (!approvedEffects) {
            return yield* Effect.fail(
              new TestTimeCapabilityError({
                code: "invalid_input",
                message: "approvedEffects is required to approve operational admission.",
                status: 400
              })
            )
          }

          const admitted = yield* capabilities.approveOperationalAdmission(
            principal.accountId,
            capabilityId,
            approvedEffects,
            {
              ...(body.ttlMs !== undefined ? { ttlMs: body.ttlMs } : {}),
              ...(body.scope !== undefined ? { scope: body.scope } : {}),
              ...(body.principalId !== undefined ? { principalId: body.principalId } : {}),
              ...(body.requestId !== undefined ? { requestId: body.requestId } : {})
            }
          )
          return yield* jsonResponse({
            ok: true,
            capability: admitted.capability,
            grant: admitted.grant,
            evalRun: admitted.evalRun
          })
        }).pipe(Effect.catch(mapCapabilityError))
      ),

      declareRoute(CAPABILITY_ROUTE_AUTH_SPECS.executeCapability, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const capabilityId = yield* readCapabilityIdParam
          const body = yield* readJsonBody(req, ExecuteCapabilityHttpRequest)
          const executed = yield* capabilities.executeCapability(
            principal.accountId,
            capabilityId,
            body.input,
            {
              ...(body.requiredEffects !== undefined
                ? { requiredEffects: body.requiredEffects }
                : {}),
              ...(body.targetPath !== undefined ? { targetPath: body.targetPath } : {}),
              ...(body.targetHost !== undefined ? { targetHost: body.targetHost } : {}),
              ...(body.principalId !== undefined ? { principalId: body.principalId } : {}),
              ...(body.grantId !== undefined ? { grantId: body.grantId } : {})
            }
          )
          return yield* jsonResponse({
            ok: true,
            output: executed.output,
            receipt: executed.receipt,
            grantId: executed.grant.grantId
          })
        }).pipe(Effect.catch(mapCapabilityError))
      ),

      declareRoute(CAPABILITY_ROUTE_AUTH_SPECS.revokeCapability, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const capabilityId = yield* readCapabilityIdParam
          const revoked = yield* capabilities.revokeCapability(
            principal.accountId,
            capabilityId
          )
          return yield* jsonResponse(revoked)
        }).pipe(Effect.catch(mapCapabilityError))
      ),

      declareRoute(CAPABILITY_ROUTE_AUTH_SPECS.exportCapabilityManifest, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const capabilityId = yield* readCapabilityIdParam
          const manifest = yield* capabilities.exportSignedManifest(
            principal.accountId,
            capabilityId
          )
          return yield* jsonResponse({ ok: true, manifest })
        }).pipe(Effect.catch(mapCapabilityError))
      )
    ]
  })
)
