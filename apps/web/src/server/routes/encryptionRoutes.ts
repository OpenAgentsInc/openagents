/**
 * Cloud KMS & Enterprise BYOK/CMEK management HTTP routes (`/api/encryption/*`, `/api/teams/:teamId/cmk*`).
 *
 * Security invariants:
 *  - Every route declares an explicit static `authScope` via `routeAuth.ts`.
 *  - Team CMEK routes verify active team membership via `TeamProjectStore` before accessing or mutating keys.
 *  - Responses NEVER expose raw DEKs, wrapped DEKs, or GCP OAuth tokens.
 */
import { Effect, Schema } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import { Auth } from "../Auth.ts"
import { CmekUnavailableError } from "../crypto/CloudKmsProvider.ts"
import { EncryptionKeyService } from "../crypto/EncryptionKeyService.ts"
import { VaultCryptoError } from "../crypto/VaultCryptoV2.ts"
import {
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError
} from "../http/apiRouteHelpers.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import {
  declareRoute,
  ENCRYPTION_ROUTE_AUTH_SPECS,
  type DeclaredRouteSpec
} from "./routeAuth.ts"

const RegisterTeamCmkBodySchema = Schema.Struct({
  kmsKeyResource: Schema.String,
  kmsProvider: Schema.optional(Schema.Literals(["gcp_kms", "aws_kms"])),
  serviceAccountEmail: Schema.optional(Schema.String)
})

const TEAM_ID_RE = /^[a-zA-Z0-9._-]{1,64}$/

const readTeamIdParam = HttpRouter.params.pipe(
  Effect.flatMap((params) => {
    const raw = (params["teamId"] ?? "").trim()
    if (!TEAM_ID_RE.test(raw)) {
      return Effect.fail(new VaultCryptoError("invalid_aad", "Invalid teamId parameter.", 400))
    }
    return Effect.succeed(raw)
  })
)

const mapEncryptionError = (err: unknown) => {
  if (err instanceof CmekUnavailableError) {
    return jsonResponse(
      {
        error: err.message,
        code: err.reason
      },
      423,
      { "cache-control": "no-store" }
    )
  }
  if (err instanceof VaultCryptoError) {
    return jsonResponse(
      {
        error: err.message,
        code: err.reason
      },
      err.status,
      { "cache-control": "no-store" }
    )
  }
  return mapAnyError(err)
}

export const ENCRYPTION_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  ENCRYPTION_ROUTE_AUTH_SPECS
)

export const EncryptionRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const teamProjectStore = yield* TeamProjectStore
    const encryption = yield* EncryptionKeyService

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(
        req.headers as Readonly<Record<string, string | undefined>>,
        req.method
      )

    return [
      declareRoute(ENCRYPTION_ROUTE_AUTH_SPECS.encryptionStatus, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const rawTeamId = (url.searchParams.get("teamId") ?? "").trim()
          let teamId: string | undefined
          if (rawTeamId.length > 0) {
            if (!TEAM_ID_RE.test(rawTeamId)) {
              return yield* jsonError(400, "Invalid teamId query parameter.")
            }
            const teamDetails = yield* teamProjectStore.getTeam(principal.accountId, rawTeamId)
            if (!teamDetails) {
              return yield* jsonError(403, "Forbidden: not a member of the requested team.")
            }
            teamId = rawTeamId
          }
          const status = yield* encryption.getStatus({
            accountId: principal.accountId,
            teamId
          })
          return yield* jsonResponse(status, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapEncryptionError))
      ),

      declareRoute(ENCRYPTION_ROUTE_AUTH_SPECS.registerTeamCmk, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const teamId = yield* readTeamIdParam
          const teamDetails = yield* teamProjectStore.getTeam(principal.accountId, teamId)
          if (!teamDetails) {
            return yield* jsonError(403, "Forbidden: team membership required.")
          }
          const body = yield* decodeJsonBody(RegisterTeamCmkBodySchema, req)
          const result = yield* encryption.registerTeamCmk({
            teamId,
            kmsKeyResource: body.kmsKeyResource,
            kmsProvider: body.kmsProvider,
            serviceAccountEmail: body.serviceAccountEmail
          })
          return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapEncryptionError))
      ),

      declareRoute(ENCRYPTION_ROUTE_AUTH_SPECS.evictTeamCmk, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const teamId = yield* readTeamIdParam
          const teamDetails = yield* teamProjectStore.getTeam(principal.accountId, teamId)
          if (!teamDetails) {
            return yield* jsonError(403, "Forbidden: team membership required.")
          }
          const { evictedCount } = yield* encryption.evictTeamDeks(teamId)
          return yield* jsonResponse(
            {
              ok: true,
              teamId,
              evictedCount
            },
            200,
            { "cache-control": "no-store" }
          )
        }).pipe(Effect.catch(mapEncryptionError))
      )
    ]
  })
)
