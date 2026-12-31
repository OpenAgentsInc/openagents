/**
 * Domain D1 Reactive `LiveQuery` Definitions (`apps/web/src/server/domains/d1-accounts-billing/liveQueries.ts`).
 *
 * Exports `D1_LIVE_QUERIES` (`accounts:me`, `accounts:getCreditStatus`, `teams:list`,
 * `teams:getDetails`, `publicProjects:get`) backed by `@openagentsinc/server-core/server` `LiveQuery.define`.
 *
 * Every query enforces `ctx.actor` authorization (failing with `LiveQueryError` / `AuthorizationError`
 * when unauthorized) and subscribes to deterministic topic keys (`account:me:{accountId}`,
 * `account:credits:{accountId}`, `teams:account:{accountId}`, `team:{teamId}`,
 * `publicProject:{teamSlug}:{projectSlug}`, `publicProjects:all`) invalidated in `afterCommit`
 * by `accountsRepository`, `creditsRepository`, and `teamsRepository`.
 */
import { parseTeamCreditAccountId, teamCreditAccountId } from "@openagentsinc/shared/credits.ts"
import {
  type AnyLiveQueryDefinition,
  AuthorizationError,
  Db,
  type DbError,
  LiveQuery,
  type LiveQueryContext
} from "@openagentsinc/server-core/server"
import { Effect, Schema } from "effect"
import { buildPublicCreditStatus } from "../../lib/creditLedgerTypes.ts"
import type { TeamProjectStoreError } from "../../lib/teamProjectStoreTypes.ts"
import { makeD1AccountsRepository } from "./accountsRepository.ts"
import { makeD1CreditsRepository } from "./creditsRepository.ts"
import { d1Topics } from "./dbRuntime.ts"
import { makeD1TeamsRepository } from "./teamsRepository.ts"

export interface D1LiveQueryActor {
  readonly id: string
  readonly roles?: ReadonlyArray<string> | undefined
}

const extractActorId = (actor: unknown): string | null => {
  if (typeof actor === "object" && actor !== null && "id" in actor && typeof actor.id === "string") {
    const clean = actor.id.trim()
    return clean.length > 0 ? clean : null
  }
  return null
}

const requireAuthenticatedActor = (
  queryName: string,
  ctx: LiveQueryContext<unknown>
): Effect.Effect<string, AuthorizationError> => {
  const actorId = extractActorId(ctx.actor)
  if (!actorId) {
    return Effect.fail(
      new AuthorizationError({
        ability: queryName,
        resource: "D1LiveQuery",
        message: `Authentication required for live query "${queryName}".`
      })
    )
  }
  return Effect.succeed(actorId)
}

const AccountsMeArgs = Schema.Struct({})

export const accountsMeLiveQuery = LiveQuery.define<
  typeof AccountsMeArgs,
  typeof Schema.Unknown,
  D1LiveQueryActor | null,
  AuthorizationError | DbError,
  Db
>({
  name: "accounts:me",
  argsSchema: AccountsMeArgs,
  resultSchema: Schema.Unknown,
  topics: (_args, ctx) => {
    const actorId = extractActorId(ctx.actor)
    return actorId ? [d1Topics.accountMe(actorId)] : []
  },
  authorize: (_args, ctx) => extractActorId(ctx.actor) !== null,
  run: (_args, ctx) =>
    Effect.gen(function* () {
      const actorId = yield* requireAuthenticatedActor("accounts:me", ctx)
      const db = yield* Db
      const repo = makeD1AccountsRepository({ db })
      const [profile, devices, referralStats] = yield* Effect.all([
        repo.me(actorId),
        repo.listDevices(actorId),
        repo.getReferralStats(actorId)
      ])
      return {
        accountId: actorId,
        profile,
        devices,
        referralStats
      }
    })
})

const AccountsGetCreditStatusArgs = Schema.Struct({
  teamId: Schema.optional(Schema.String),
  accountId: Schema.optional(Schema.String),
  githubConnected: Schema.optional(Schema.Boolean),
  githubLogin: Schema.optional(Schema.NullOr(Schema.String)),
  githubUserId: Schema.optional(Schema.NullOr(Schema.String)),
  githubCreatedAtMs: Schema.optional(Schema.NullOr(Schema.Number)),
  nowMs: Schema.optional(Schema.Number)
})

export const accountsGetCreditStatusLiveQuery = LiveQuery.define<
  typeof AccountsGetCreditStatusArgs,
  typeof Schema.Unknown,
  D1LiveQueryActor | null,
  AuthorizationError | DbError | TeamProjectStoreError,
  Db
>({
  name: "accounts:getCreditStatus",
  argsSchema: AccountsGetCreditStatusArgs,
  resultSchema: Schema.Unknown,
  topics: (args, ctx) => {
    const actorId = extractActorId(ctx.actor)
    if (!actorId) return []
    const cleanTeamId = (args.teamId ?? "").trim()
    const targetAccount =
      cleanTeamId.length > 0
        ? teamCreditAccountId(cleanTeamId)
        : (args.accountId ?? "").trim() || actorId
    const topics: Array<string> = [d1Topics.accountCredits(targetAccount)]
    if (cleanTeamId.length > 0) {
      topics.push(d1Topics.team(cleanTeamId))
    }
    return topics
  },
  authorize: (args, ctx) =>
    Effect.gen(function* () {
      const actorId = extractActorId(ctx.actor)
      if (!actorId) return false
      const explicitTeamId =
        (args.teamId ?? "").trim() ||
        (args.accountId ? (parseTeamCreditAccountId(args.accountId) ?? "") : "")
      if (explicitTeamId.length > 0) {
        const db = yield* Db
        const details = yield* makeD1TeamsRepository({ db }).getTeam(actorId, explicitTeamId)
        return details !== null
      }
      if (args.accountId && args.accountId.trim() !== actorId) {
        return false
      }
      return true
    }),
  run: (args, ctx) =>
    Effect.gen(function* () {
      const actorId = yield* requireAuthenticatedActor("accounts:getCreditStatus", ctx)
      const db = yield* Db
      const teamsRepo = makeD1TeamsRepository({ db })
      const creditsRepo = makeD1CreditsRepository({ db })

      const explicitTeamId =
        (args.teamId ?? "").trim() ||
        (args.accountId ? (parseTeamCreditAccountId(args.accountId) ?? "") : "")

      let billingAccountId = actorId
      let teamName: string | null | undefined = undefined

      if (explicitTeamId.length > 0) {
        const teamDetails = yield* teamsRepo.getTeam(actorId, explicitTeamId)
        if (!teamDetails) {
          return yield* Effect.fail(
            new AuthorizationError({
              ability: "view",
              resource: "Team",
              message: "Forbidden: caller is not a member of the requested team."
            })
          )
        }
        billingAccountId = teamCreditAccountId(explicitTeamId)
        teamName = teamDetails.team.name
      } else if (args.accountId && args.accountId.trim() !== actorId) {
        return yield* Effect.fail(
          new AuthorizationError({
            ability: "view",
            resource: "AccountCredits",
            message: "Forbidden: cannot subscribe to another account's credit status."
          })
        )
      }

      const summary = yield* creditsRepo.getAccountSummary(billingAccountId, args.nowMs)
      const ghClaimCheck =
        args.githubUserId && args.githubUserId.trim().length > 0
          ? yield* creditsRepo.checkGitHubClaimed(args.githubUserId)
          : null

      return buildPublicCreditStatus({
        summary,
        scope: explicitTeamId.length > 0 ? "team" : "personal",
        teamId: explicitTeamId.length > 0 ? explicitTeamId : null,
        ...(teamName !== undefined ? { teamName } : {}),
        githubConnected: args.githubConnected ?? false,
        githubLogin: args.githubLogin ?? null,
        githubUserId: args.githubUserId ?? null,
        githubCreatedAtMs: args.githubCreatedAtMs ?? null,
        githubClaimCheck: ghClaimCheck,
        nowMs: args.nowMs
      })
    })
})

const TeamsListArgs = Schema.Struct({
  email: Schema.optional(Schema.String)
})

export const teamsListLiveQuery = LiveQuery.define<
  typeof TeamsListArgs,
  typeof Schema.Unknown,
  D1LiveQueryActor | null,
  AuthorizationError | TeamProjectStoreError,
  Db
>({
  name: "teams:list",
  argsSchema: TeamsListArgs,
  resultSchema: Schema.Unknown,
  topics: (_args, ctx) => {
    const actorId = extractActorId(ctx.actor)
    return actorId ? [d1Topics.teamsForAccount(actorId)] : []
  },
  authorize: (_args, ctx) => extractActorId(ctx.actor) !== null,
  run: (args, ctx) =>
    Effect.gen(function* () {
      const actorId = yield* requireAuthenticatedActor("teams:list", ctx)
      const db = yield* Db
      const repo = makeD1TeamsRepository({ db })
      return yield* repo.listTeams(actorId, args.email)
    })
})

const TeamsGetDetailsArgs = Schema.Struct({
  teamId: Schema.String
})

export const teamsGetDetailsLiveQuery = LiveQuery.define<
  typeof TeamsGetDetailsArgs,
  typeof Schema.Unknown,
  D1LiveQueryActor | null,
  AuthorizationError | TeamProjectStoreError,
  Db
>({
  name: "teams:getDetails",
  argsSchema: TeamsGetDetailsArgs,
  resultSchema: Schema.Unknown,
  topics: (args, ctx) => {
    const actorId = extractActorId(ctx.actor)
    return actorId ? [d1Topics.team(args.teamId.trim()), d1Topics.teamsForAccount(actorId)] : []
  },
  authorize: (args, ctx) =>
    Effect.gen(function* () {
      const actorId = extractActorId(ctx.actor)
      if (!actorId) return false
      const db = yield* Db
      const details = yield* makeD1TeamsRepository({ db }).getTeam(actorId, args.teamId.trim())
      return details !== null
    }),
  run: (args, ctx) =>
    Effect.gen(function* () {
      const actorId = yield* requireAuthenticatedActor("teams:getDetails", ctx)
      const db = yield* Db
      const repo = makeD1TeamsRepository({ db })
      const details = yield* repo.getTeam(actorId, args.teamId.trim())
      if (!details) {
        return yield* Effect.fail(
          new AuthorizationError({
            ability: "view",
            resource: "Team",
            message: "Forbidden: team does not exist or caller is not a team member."
          })
        )
      }
      return details
    })
})

const PublicProjectsGetArgs = Schema.Struct({
  teamSlug: Schema.String,
  projectSlug: Schema.String
})

export const publicProjectsGetLiveQuery = LiveQuery.define<
  typeof PublicProjectsGetArgs,
  typeof Schema.Unknown,
  D1LiveQueryActor | null,
  TeamProjectStoreError,
  Db
>({
  name: "publicProjects:get",
  argsSchema: PublicProjectsGetArgs,
  resultSchema: Schema.Unknown,
  topics: (args) => [
    d1Topics.publicProject(args.teamSlug.trim(), args.projectSlug.trim()),
    d1Topics.publicProjectsAll
  ],
  run: (args) =>
    Effect.gen(function* () {
      const db = yield* Db
      const repo = makeD1TeamsRepository({ db })
      return yield* repo.getPublicProjectBySlug(args.teamSlug.trim(), args.projectSlug.trim())
    })
})

export const D1_LIVE_QUERIES: ReadonlyArray<AnyLiveQueryDefinition> = [
  accountsMeLiveQuery,
  accountsGetCreditStatusLiveQuery,
  teamsListLiveQuery,
  teamsGetDetailsLiveQuery,
  publicProjectsGetLiveQuery
]
