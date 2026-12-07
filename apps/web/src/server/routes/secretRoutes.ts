import { timingSafeEqual } from "node:crypto"
import { Effect, Redacted } from "effect"
import { HttpRouter, type HttpServerRequest, HttpServerResponse } from "effect/http"
import type { SecretRequestDelivery, SecretRequestField } from "@openagentsinc/shared/secrets.ts"
import { Auth, AuthError } from "../Auth.ts"
import {
  type AnswerSecretRequestPayload,
  SecretProviderError,
  SecretProviderRegistry
} from "../secrets/SecretProvider.ts"
import {
  declareRoute,
  SECRET_ROUTE_AUTH_SPECS,
  SECRET_ROUTE_SPECS
} from "./routeAuth.ts"

export { SECRET_ROUTE_SPECS }

const SESSION_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/
const REQUEST_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

const readJsonObject = (
  req: HttpServerRequest.HttpServerRequest
): Effect.Effect<Record<string, unknown>, SecretProviderError> =>
  req.json.pipe(
    Effect.flatMap((raw) =>
      raw !== null && typeof raw === "object" && !Array.isArray(raw)
        ? Effect.succeed(raw as Record<string, unknown>)
        : Effect.fail(
            new SecretProviderError("fields_mismatch", "Expected a JSON object body.", 400)
          )
    ),
    Effect.catch(() =>
      Effect.fail(new SecretProviderError("fields_mismatch", "Invalid JSON request body.", 400))
    )
  )

const verifySandboxBridgeToken = (req: HttpServerRequest.HttpServerRequest): boolean => {
  const expected = (process.env["OA_SANDBOX_BRIDGE_TOKEN"] ?? "").trim()
  if (expected.length === 0) return false
  const headerToken = req.headers["x-oa-sandbox-token"]
  const authHeader = req.headers["authorization"]
  let provided = typeof headerToken === "string" ? headerToken.trim() : ""
  if (
    provided.length === 0 &&
    typeof authHeader === "string" &&
    authHeader.toLowerCase().startsWith("bearer ")
  ) {
    provided = authHeader.slice(7).trim()
  }
  if (provided.length === 0) return false
  const a = Buffer.from(provided, "utf8")
  const b = Buffer.from(expected, "utf8")
  return a.length === b.length && timingSafeEqual(a, b)
}

const mapSecretRouteError = (
  err: unknown
): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
  }
  if (err instanceof SecretProviderError) {
    // Never echo back raw secret input in error messages
    return jsonResponse({ error: err.message, code: err.code }, err.status)
  }
  return jsonResponse({ error: "Secret request failed.", code: "internal_error" }, 500)
}

const parseDelivery = (raw: unknown): SecretRequestDelivery =>
  raw === "loopback_proxy" || raw === "file" ? raw : "memory"

const parseFields = (raw: unknown): ReadonlyArray<SecretRequestField> | undefined => {
  if (!Array.isArray(raw) || raw.length === 0) return undefined
  const fields: Array<SecretRequestField> = []
  for (const item of raw) {
    if (typeof item !== "object" || item === null || Array.isArray(item)) continue
    const rec = item as Record<string, unknown>
    const name = typeof rec["name"] === "string" ? rec["name"].trim() : ""
    const label = typeof rec["label"] === "string" ? rec["label"].trim() : ""
    if (name.length === 0 || label.length === 0) continue
    const placeholder =
      typeof rec["placeholder"] === "string" && rec["placeholder"].trim().length > 0
        ? rec["placeholder"].trim()
        : undefined
    const secret = typeof rec["secret"] === "boolean" ? rec["secret"] : undefined
    fields.push({
      name,
      label,
      ...(placeholder !== undefined ? { placeholder } : {}),
      ...(secret !== undefined ? { secret } : {})
    })
  }
  return fields.length > 0 ? fields : undefined
}

const parseAnswerBody = (
  body: Record<string, unknown>
): Effect.Effect<AnswerSecretRequestPayload, SecretProviderError> => {
  const type = typeof body["type"] === "string" ? body["type"].trim() : ""
  if (type === "decline") {
    return Effect.succeed({ type: "decline" })
  }
  if (type === "reference") {
    const providerId = typeof body["providerId"] === "string" ? body["providerId"].trim() : ""
    const reference = typeof body["reference"] === "string" ? body["reference"].trim() : ""
    if (providerId.length === 0 || reference.length === 0) {
      return Effect.fail(
        new SecretProviderError(
          "invalid_reference",
          "Both providerId and reference are required.",
          400
        )
      )
    }
    return Effect.succeed({ type: "reference", providerId, reference })
  }
  if (type === "save") {
    if (typeof body["secret"] === "string") {
      return Effect.succeed({ type: "save", secret: body["secret"] })
    }
    if (
      typeof body["values"] === "object" &&
      body["values"] !== null &&
      !Array.isArray(body["values"])
    ) {
      const rawValues = body["values"] as Record<string, unknown>
      const values: Record<string, string> = {}
      for (const [k, v] of Object.entries(rawValues)) {
        if (typeof v === "string") values[k] = v
      }
      return Effect.succeed({ type: "save", values })
    }
  }
  return Effect.fail(
    new SecretProviderError(
      "fields_mismatch",
      "Answer payload must specify type 'save', 'reference', or 'decline'.",
      400
    )
  )
}

/**
 * Ephemeral in-memory secret provider & in-thread secret request routes.
 *
 * Security contract:
 * - Secret values are stored ONLY in `SecretProviderRegistry` RAM (`Redacted`)
 *   behind one-use refs for loopback proxy consumption.
 * - ZERO secret values are ever written to `SessionEventStore`, Convex
 *   `turnEvents`, transcripts, logs, or HTTP API responses (except the single
 *   internal bridge consumption endpoint gated by `OA_SANDBOX_BRIDGE_TOKEN`).
 */
export const SecretRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const secrets = yield* SecretProviderRegistry

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method)

    return [
      declareRoute(SECRET_ROUTE_AUTH_SPECS.listProviders, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          return yield* jsonResponse(
            {
              providers: secrets.listSources({
                accountId: principal.accountId,
                authMode: auth.mode
              })
            },
            200
          )
        }).pipe(Effect.catch(mapSecretRouteError))
      ),

      declareRoute(SECRET_ROUTE_AUTH_SPECS.testProviderReference, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonObject(req)
          const providerId =
            typeof body["providerId"] === "string" ? body["providerId"].trim() : ""
          const refsRaw = Array.isArray(body["references"])
            ? body["references"].filter((x): x is string => typeof x === "string")
            : typeof body["reference"] === "string"
              ? [body["reference"]]
              : []
          if (providerId.length === 0 || refsRaw.length === 0) {
            return yield* Effect.fail(
              new SecretProviderError(
                "invalid_reference",
                "providerId and at least one reference are required.",
                400
              )
            )
          }
          const resolved = yield* secrets.resolveReferences(providerId, refsRaw, {
            accountId: principal.accountId,
            authMode: auth.mode
          })
          const resolvedCount = resolved.filter((v) => v !== undefined).length
          // Return strictly counts/status — NEVER raw secret values.
          return yield* jsonResponse(
            {
              ok: resolvedCount === refsRaw.length,
              total: refsRaw.length,
              resolvedCount
            },
            200
          )
        }).pipe(Effect.catch(mapSecretRouteError))
      ),

      declareRoute(SECRET_ROUTE_AUTH_SPECS.listSessionRequests, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const sessionId = (params["id"] ?? "").trim()
          if (!SESSION_ID_RE.test(sessionId)) {
            return yield* Effect.fail(
              new SecretProviderError("fields_mismatch", "Invalid session id.", 400)
            )
          }
          const requests = yield* secrets.listSessionRequests(principal.accountId, sessionId)
          return yield* jsonResponse({ requests }, 200)
        }).pipe(Effect.catch(mapSecretRouteError))
      ),

      declareRoute(SECRET_ROUTE_AUTH_SPECS.createSessionRequest, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const sessionId = (params["id"] ?? "").trim()
          if (!SESSION_ID_RE.test(sessionId)) {
            return yield* Effect.fail(
              new SecretProviderError("fields_mismatch", "Invalid session id.", 400)
            )
          }
          const body = yield* readJsonObject(req)
          const label = typeof body["label"] === "string" ? body["label"].trim() : ""
          const reason = typeof body["reason"] === "string" ? body["reason"].trim() : ""
          if (label.length === 0) {
            return yield* Effect.fail(
              new SecretProviderError("fields_mismatch", "Secret request label is required.", 400)
            )
          }
          const request = yield* secrets.createRequest({
            sessionId,
            accountId: principal.accountId,
            label,
            reason,
            url: typeof body["url"] === "string" ? body["url"] : undefined,
            placeholder: typeof body["placeholder"] === "string" ? body["placeholder"] : undefined,
            delivery: parseDelivery(body["delivery"]),
            fields: parseFields(body["fields"])
          })
          return yield* jsonResponse({ ok: true, request }, 201)
        }).pipe(Effect.catch(mapSecretRouteError))
      ),

      declareRoute(SECRET_ROUTE_AUTH_SPECS.answerSessionRequest, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const sessionId = (params["id"] ?? "").trim()
          const requestId = (params["requestId"] ?? "").trim()
          if (!SESSION_ID_RE.test(sessionId) || !REQUEST_ID_RE.test(requestId)) {
            return yield* Effect.fail(
              new SecretProviderError("fields_mismatch", "Invalid session or request id.", 400)
            )
          }
          const body = yield* readJsonObject(req)
          const answer = yield* parseAnswerBody(body)
          const result = yield* secrets.answerRequest({
            accountId: principal.accountId,
            sessionId,
            requestId,
            answer,
            authMode: auth.mode
          })
          // Never expose secret values; return metadata + opaque one-time refs only.
          return yield* jsonResponse(
            {
              ok: true,
              request: result.request,
              refKeys: Object.keys(result.oneTimeRefs)
            },
            200
          )
        }).pipe(Effect.catch(mapSecretRouteError))
      ),

      declareRoute(SECRET_ROUTE_AUTH_SPECS.consumeSandboxSecretRef, (req) =>
        Effect.gen(function*() {
          if (!verifySandboxBridgeToken(req)) {
            return yield* jsonResponse(
              { error: "Forbidden: valid sandbox bridge token required.", code: "forbidden" },
              403
            )
          }
          const body = yield* readJsonObject(req)
          const ref = typeof body["ref"] === "string" ? body["ref"].trim() : ""
          const sessionId = typeof body["sessionId"] === "string" ? body["sessionId"].trim() : ""
          if (!SESSION_ID_RE.test(sessionId) || ref.length === 0) {
            return yield* Effect.fail(
              new SecretProviderError("invalid_ref", "Valid ref and sessionId are required.", 400)
            )
          }
          const redacted = yield* secrets.consumeSecretRef({ ref, sessionId })
          return yield* jsonResponse(
            { ok: true, value: Redacted.value(redacted), consumed: true },
            200
          )
        }).pipe(Effect.catch(mapSecretRouteError))
      )
    ]
  })
)
