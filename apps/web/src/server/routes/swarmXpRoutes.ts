// Firm reason: 6 (HTTP API routes for Torrent Seeding XP (NIP-XP swarm-seed) & OpenAgents Pro USD Credit rewards #14534 #14536)
/**
 * Torrent Seeding XP & Pro USD Credit Reward HTTP routes (`/api/xp/swarm/*`).
 *
 * Security invariants:
 *  - Every route declares an explicit static `authScope` in `routeAuth.ts`.
 *  - Self-reported upload counters are never accepted; only verified BEP 52 Merkle block proofs
 *    and Schnorr-signed `1985`/`3193` events earn XP and Pro USD credits.
 */
import { Effect, Schema } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import { isAdminEmail } from "@openagentsinc/shared/admin.ts"
import type { SignedNostrEvent } from "@openagentsinc/shared/nip-schnorr.ts"
import { PylonXpRuleSchema } from "@openagentsinc/shared/pylon-xp.ts"
import { Auth } from "../Auth.ts"
import { decodeJsonBody, jsonResponse, mapAnyError } from "../http/apiRouteHelpers.ts"
import { SwarmXpError, SwarmXpRewardsService } from "../SwarmXpRewardsService.ts"
import {
  declareRoute,
  SWARM_XP_ROUTE_AUTH_SPECS,
  type DeclaredRouteSpec
} from "./routeAuth.ts"

const SignedNostrEventSchema = Schema.Struct({
  id: Schema.String,
  pubkey: Schema.String,
  created_at: Schema.Number,
  kind: Schema.Number,
  tags: Schema.Array(Schema.Array(Schema.String)),
  content: Schema.String,
  sig: Schema.String
})

const LinkSeederBodySchema = Schema.Struct({
  linkEvent: SignedNostrEventSchema,
  githubUserId: Schema.optional(Schema.String)
})

const CreateChallengeBodySchema = Schema.Struct({
  seederPubkey: Schema.String,
  btmh: Schema.String,
  totalBlocks: Schema.optional(Schema.Number)
})

const Bep52BlockProofSchema = Schema.Struct({
  blockIndex: Schema.Number,
  blockBase64: Schema.String,
  siblings: Schema.Array(Schema.String)
})

const SubmitChallengeBodySchema = Schema.Struct({
  challengeId: Schema.String,
  proofs: Schema.Array(Bep52BlockProofSchema),
  responseEvent: SignedNostrEventSchema,
  reportedBurstMs: Schema.optional(Schema.Number)
})

const ClaimRewardsBodySchema = Schema.Struct({
  githubUserId: Schema.optional(Schema.String)
})

const RevokeAwardBodySchema = Schema.Struct({
  awardEventId: Schema.String,
  reason: Schema.String
})

const PylonAwardBodySchema = Schema.Struct({
  rule: PylonXpRuleSchema,
  receiptEvent: Schema.optional(SignedNostrEventSchema),
  verdictEvent: SignedNostrEventSchema,
  corroboratorEvent: Schema.optional(SignedNostrEventSchema)
})

const PylonRevokeBodySchema = Schema.Struct({
  strikeVerdictEvent: SignedNostrEventSchema,
  awardEventId: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String)
})

const mapSwarmXpError = (err: unknown) => {
  if (err instanceof SwarmXpError) {
    return jsonResponse(
      { error: err.message, code: err.code },
      err.status,
      { "cache-control": "no-store" }
    )
  }
  return mapAnyError(err)
}

export const SWARM_XP_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = Object.values(
  SWARM_XP_ROUTE_AUTH_SPECS
)

export const SwarmXpRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const swarmXp = yield* SwarmXpRewardsService

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(
        req.headers as Readonly<Record<string, string | undefined>>,
        req.method,
        req.url
      )

    return [
      declareRoute(
        SWARM_XP_ROUTE_AUTH_SPECS.status,
        (req) =>
          Effect.gen(function*() {
            const session = yield* authenticate(req)
            const status = yield* swarmXp.getAccountStatus(session.accountId)
            return yield* jsonResponse(status, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch((err) => mapSwarmXpError(err)))
      ),

      declareRoute(
        SWARM_XP_ROUTE_AUTH_SPECS.link,
        (req) =>
          Effect.gen(function*() {
            const session = yield* authenticate(req)
            const body = yield* decodeJsonBody(LinkSeederBodySchema, req)
            const result = yield* swarmXp.linkSeederKey({
              accountId: session.accountId,
              githubUserId: body.githubUserId ?? null,
              linkEvent: body.linkEvent as unknown as SignedNostrEvent
            })
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch((err) => mapSwarmXpError(err)))
      ),

      declareRoute(
        SWARM_XP_ROUTE_AUTH_SPECS.challenge,
        (req) =>
          Effect.gen(function*() {
            const session = yield* authenticate(req)
            const body = yield* decodeJsonBody(CreateChallengeBodySchema, req)
            const challenge = yield* swarmXp.createChallenge({
              accountId: session.accountId,
              seederPubkey: body.seederPubkey,
              btmh: body.btmh,
              totalBlocks: body.totalBlocks
            })
            return yield* jsonResponse(challenge, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch((err) => mapSwarmXpError(err)))
      ),

      declareRoute(
        SWARM_XP_ROUTE_AUTH_SPECS.submitChallenge,
        (req) =>
          Effect.gen(function*() {
            const session = yield* authenticate(req)
            const body = yield* decodeJsonBody(SubmitChallengeBodySchema, req)
            const result = yield* swarmXp.submitChallengeProof({
              accountId: session.accountId,
              challengeId: body.challengeId,
              proofs: body.proofs,
              responseEvent: body.responseEvent as unknown as SignedNostrEvent,
              reportedBurstMs: body.reportedBurstMs
            })
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch((err) => mapSwarmXpError(err)))
      ),

      declareRoute(
        SWARM_XP_ROUTE_AUTH_SPECS.claim,
        (req) =>
          Effect.gen(function*() {
            const session = yield* authenticate(req)
            const body = yield* decodeJsonBody(ClaimRewardsBodySchema, req).pipe(
              Effect.catch(() => Effect.succeed({ githubUserId: undefined }))
            )
            const result = yield* swarmXp.claimRewards({
              accountId: session.accountId,
              githubUserId: body.githubUserId ?? null
            })
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch((err) => mapSwarmXpError(err)))
      ),

      declareRoute(
        SWARM_XP_ROUTE_AUTH_SPECS.revoke,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            if (!isAdminEmail(principal.email)) {
              return yield* Effect.fail(
                new SwarmXpError("Forbidden: admin privileges required to revoke awards.", 403, "invalid_input")
              )
            }
            const body = yield* decodeJsonBody(RevokeAwardBodySchema, req)
            const result = yield* swarmXp.revokeAward({
              awardEventId: body.awardEventId,
              reason: body.reason
            })
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch((err) => mapSwarmXpError(err)))
      ),

      declareRoute(
        SWARM_XP_ROUTE_AUTH_SPECS.pylonAward,
        (req) =>
          Effect.gen(function*() {
            const session = yield* authenticate(req)
            const body = yield* decodeJsonBody(PylonAwardBodySchema, req)
            const result = yield* swarmXp.recordPylonAward({
              accountId: session.accountId,
              rule: body.rule,
              ...(body.receiptEvent !== undefined
                ? { receiptEvent: body.receiptEvent as unknown as SignedNostrEvent }
                : {}),
              verdictEvent: body.verdictEvent as unknown as SignedNostrEvent,
              ...(body.corroboratorEvent !== undefined
                ? { corroboratorEvent: body.corroboratorEvent as unknown as SignedNostrEvent }
                : {})
            })
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch((err) => mapSwarmXpError(err)))
      ),

      declareRoute(
        SWARM_XP_ROUTE_AUTH_SPECS.pylonRevoke,
        (req) =>
          Effect.gen(function*() {
            yield* authenticate(req)
            const body = yield* decodeJsonBody(PylonRevokeBodySchema, req)
            const result = yield* swarmXp.revokePylonStrike({
              strikeVerdictEvent: body.strikeVerdictEvent as unknown as SignedNostrEvent,
              ...(body.awardEventId !== undefined ? { awardEventId: body.awardEventId } : {}),
              ...(body.reason !== undefined ? { reason: body.reason } : {})
            })
            return yield* jsonResponse(result, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch((err) => mapSwarmXpError(err)))
      )
    ]
  })
)
