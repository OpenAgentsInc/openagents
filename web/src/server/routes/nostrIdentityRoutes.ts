import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import { resolveRequestOrigin } from "../../mcp/OAuthServer.ts"
import {
  ExportAtifRequestSchema,
  ExportNipAgentRequestSchema,
  ImportNipAgentRequestSchema,
  Nip98AuthRequestSchema,
  UpdateDataRightsRequestSchema
} from "../../shared/sovereign-identity.ts"
import { AtifPrivacyError, AtifPrivacyService } from "../AtifPrivacyService.ts"
import {
  Auth,
  AuthError,
  SESSION_COOKIE_NAME,
  signSessionToken
} from "../Auth.ts"
import {
  CreditLedgerService,
  ensureAccountTrialSummary
} from "../CreditLedgerService.ts"
import {
  NostrIdentityError,
  NostrIdentityService
} from "../NostrIdentityService.ts"
import {
  declareRoute,
  NOSTR_IDENTITY_ROUTE_AUTH_SPECS,
  NOSTR_IDENTITY_ROUTE_SPECS
} from "./routeAuth.ts"

export { NOSTR_IDENTITY_ROUTE_SPECS }

const jsonResponse = (
  body: unknown,
  status = 200,
  extraHeaders?: Readonly<Record<string, string>>
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: {
      "cache-control": "no-store",
      ...(extraHeaders ?? {})
    }
  }).pipe(Effect.orDie)

const readJsonBody = <S extends Schema.Top & { readonly DecodingServices: never }>(
  req: HttpServerRequest.HttpServerRequest,
  schema: S
): Effect.Effect<S["Type"], NostrIdentityError> =>
  req.json.pipe(
    Effect.mapError(
      () => new NostrIdentityError("Invalid JSON request body.", 400, "invalid_input")
    ),
    Effect.flatMap((raw) =>
      Schema.decodeUnknownEffect(schema)(raw).pipe(
        Effect.mapError(
          (err) =>
            new NostrIdentityError(
              `Invalid request payload: ${String(err)}`,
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
): Effect.Effect<S["Type"], NostrIdentityError> =>
  req.text.pipe(
    Effect.mapError(
      () => new NostrIdentityError("Unable to read request body.", 400, "invalid_input")
    ),
    Effect.flatMap((rawText) => {
      const trimmed = rawText.trim()
      let parsed: unknown = {}
      if (trimmed.length > 0) {
        try {
          parsed = JSON.parse(trimmed)
        } catch {
          return Effect.fail(
            new NostrIdentityError("Invalid JSON request body.", 400, "invalid_input")
          )
        }
      }
      return Schema.decodeUnknownEffect(schema)(parsed).pipe(
        Effect.mapError(
          (err) =>
            new NostrIdentityError(
              `Invalid request payload: ${String(err)}`,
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
  if (err instanceof NostrIdentityError) {
    return jsonResponse({ error: err.message, code: err.code }, err.status)
  }
  if (err instanceof AtifPrivacyError) {
    return jsonResponse({ error: err.message, code: err.code }, err.status)
  }
  return jsonResponse({ error: "Internal sovereign identity error.", code: "internal_error" }, 500)
}

const buildExpectedRequestUrl = (req: HttpServerRequest.HttpServerRequest): string => {
  if (req.url.startsWith("https://") || req.url.startsWith("http://")) {
    return req.url
  }
  const origin = resolveRequestOrigin(req.headers)
  const pathPart = req.url.startsWith("/") ? req.url : `/${req.url}`
  return `${origin}${pathPart}`
}

const parseNip98HeaderEvent = (header: string | undefined): unknown | undefined => {
  if (!header || !header.startsWith("Nostr ")) return undefined
  const rawB64 = header.slice(6).trim()
  if (rawB64.length === 0) return undefined
  try {
    return JSON.parse(Buffer.from(rawB64, "base64").toString("utf8"))
  } catch {
    return undefined
  }
}

export const NostrIdentityRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const nostrIdentity = yield* NostrIdentityService
    const atifPrivacy = yield* AtifPrivacyService
    const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(req.headers, req.method, buildExpectedRequestUrl(req))

    return [
      declareRoute(NOSTR_IDENTITY_ROUTE_AUTH_SPECS.authNip98, (req) =>
        Effect.gen(function*() {
          const body = yield* readOptionalJsonBody(req, Nip98AuthRequestSchema)
          const existingPrincipal = yield* authenticate(req).pipe(
            Effect.orElseSucceed(() => null)
          )

          if (body.mode === "unlink") {
            if (!existingPrincipal) {
              return yield* Effect.fail(new AuthError("Authentication required to unlink Nostr identity.", 401))
            }
            const dataRights = yield* nostrIdentity.unlinkIdentity(existingPrincipal.accountId)
            return yield* jsonResponse({
              ok: true,
              linkedNpub: null,
              dataRights
            })
          }

          const eventPayload = body.event ?? parseNip98HeaderEvent(req.headers["authorization"])
          if (!eventPayload) {
            return yield* Effect.fail(
              new NostrIdentityError(
                "Signed NIP-98 event is required in request body or Authorization: Nostr header.",
                401,
                "invalid_input"
              )
            )
          }

          const expectedUrl = buildExpectedRequestUrl(req)
          const linkToCurrent =
            body.linkToCurrentAccount === true ||
            body.mode === "link"

          const result = yield* nostrIdentity.authenticateNip98({
            event: eventPayload,
            expectedMethod: req.method,
            expectedUrl,
            ...(linkToCurrent && existingPrincipal
              ? { currentAccountId: existingPrincipal.accountId, linkToCurrentAccount: true }
              : {})
          })

          let sessionToken: string | null = null
          let secureCookie = true
          if (auth.sessionSecret.length > 0 && body.mode !== "link") {
            const origin = resolveRequestOrigin(req.headers)
            secureCookie =
              process.env["VERCEL"] === "1" ||
              process.env["NODE_ENV"] === "production" ||
              /^https:/i.test(req.originalUrl) ||
              origin.startsWith("https://")
            sessionToken = signSessionToken(
              {
                accountId: result.accountId,
                kind: "person",
                label: `nostr:${result.npub.slice(0, 14)}`,
                npub: result.npub,
                nostrPubkey: result.pubkeyHex
              },
              auth.sessionSecret
            )
          }

          const creditSummary =
            body.mode !== "link" && creditLedgerOpt._tag === "Some"
              ? yield* ensureAccountTrialSummary(creditLedgerOpt.value, result.accountId).pipe(
                  Effect.orElseSucceed(() => null)
                )
              : null

          let response = yield* jsonResponse(
            {
              ok: true,
              accountId: result.accountId,
              npub: result.npub,
              pubkeyHex: result.pubkeyHex,
              linked: result.linked,
              sessionIssued: sessionToken !== null,
              ...(creditSummary !== null
                ? { usd_credits_micros: creditSummary.balanceUsdMicros }
                : {}),
              verification: result.verification
            },
            200
          )
          if (sessionToken !== null) {
            response = HttpServerResponse.setCookieUnsafe(
              response,
              SESSION_COOKIE_NAME,
              sessionToken,
              {
                path: "/",
                httpOnly: true,
                sameSite: "lax",
                secure: secureCookie,
                maxAge: `${60 * 60 * 24 * 14} seconds`
              }
            )
          }
          return response
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(NOSTR_IDENTITY_ROUTE_AUTH_SPECS.getSovereignIdentity, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const status = yield* nostrIdentity.getStatus(principal.accountId)
          return yield* jsonResponse(status)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(NOSTR_IDENTITY_ROUTE_AUTH_SPECS.updateDataRights, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonBody(req, UpdateDataRightsRequestSchema)
          const dataRights = yield* nostrIdentity.updateDataRights(principal.accountId, body)
          const status = yield* nostrIdentity.getStatus(principal.accountId)
          return yield* jsonResponse({
            ok: true,
            dataRights,
            status
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(NOSTR_IDENTITY_ROUTE_AUTH_SPECS.exportNipAgent, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readOptionalJsonBody(req, ExportNipAgentRequestSchema)
          const definition = yield* nostrIdentity.exportNipAgentDefinition(
            principal.accountId,
            body
          )
          return yield* jsonResponse({
            ok: true,
            definition
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(NOSTR_IDENTITY_ROUTE_AUTH_SPECS.importNipAgent, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readJsonBody(req, ImportNipAgentRequestSchema)
          const imported = yield* nostrIdentity.importNipAgentDefinition(
            principal.accountId,
            body
          )
          return yield* jsonResponse(imported)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(NOSTR_IDENTITY_ROUTE_AUTH_SPECS.exportAtif, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* readOptionalJsonBody(req, ExportAtifRequestSchema)
          const exported = yield* atifPrivacy.exportTraces(principal.accountId, body)
          return yield* jsonResponse({
            ok: true,
            ...exported
          })
        }).pipe(Effect.catch(mapError))
      )
    ]
  })
)
