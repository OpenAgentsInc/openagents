/**
 * Domain D7 Reactive `LiveQuery` Definitions (`EC-M2d`, `#15134`):
 *   - `providerAccounts:list` (`providers:list:{accountId}`, `providers:team:{teamId}`)
 *   - `github:getStatus` (`github:status:{accountId}`)
 *   - `environments:list` (`environments:list:{accountId}`, `environments:team:{teamId}`)
 *   - `agentRuntimes:list` (`runtimes:list:{accountId}`, `runtimes:team:{teamId}`)
 *
 * Enforces `ctx.actor` authentication + strict account/team ACLs and pairs with
 * `notifyTopicsAfterCommit` in the D7 SQL repositories.
 */
import {
  type AnyLiveQueryDefinition,
  Db,
  LiveQuery,
  type LiveQueryContext
} from "@openagentsinc/server-core/server"
import { builtInEnvironments } from "@openagentsinc/shared/environments.ts"
import { Effect, Schema } from "effect"
import * as S from "../../db/sharedSchemas.ts"
import {
  type EnvironmentSeedPreset,
  makeAgentRuntimesRepo,
  makeEnvironmentsRepo
} from "./d7RuntimesAndEnvsRepo.ts"
import {
  makeProviderAccountsRepo,
  ProviderAccountsRepoError
} from "./d7ProviderAccountsRepo.ts"
import { makeGitHubVaultRepo } from "./d7VaultsAndWebhooksRepo.ts"
import { getActiveTeamMemberRole } from "./dbRuntime.ts"

export interface D7LiveQueryActor {
  readonly id?: string | undefined
  readonly accountId?: string | undefined
  readonly subject?: string | undefined
}

export const extractActorAccountId = (actor: unknown): string | null => {
  if (!actor || typeof actor !== "object") return null
  const rec = actor as Record<string, unknown>
  for (const key of ["accountId", "id", "subject"] as const) {
    const val = rec[key]
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim()
    }
  }
  return null
}

const authorizeAccountAndOptionalTeam = (
  requestedAccountId: string | undefined,
  requestedTeamId: string | undefined,
  ctx: LiveQueryContext<D7LiveQueryActor>
): Effect.Effect<boolean, unknown, Db> =>
  Effect.gen(function* () {
    const actorAccountId = extractActorAccountId(ctx.actor)
    if (!actorAccountId) return false
    if (
      requestedAccountId !== undefined &&
      requestedAccountId.trim().length > 0 &&
      requestedAccountId.trim() !== actorAccountId
    ) {
      return false
    }
    if (requestedTeamId !== undefined && requestedTeamId.trim().length > 0) {
      const db = yield* Db
      const role = yield* getActiveTeamMemberRole(db, requestedTeamId.trim(), actorAccountId)
      if (!role) return false
    }
    return true
  })

const DEFAULT_LIVE_QUERY_ENV_PRESETS: ReadonlyArray<EnvironmentSeedPreset> = builtInEnvironments().map(
  (env) => ({
    id: env.id,
    name: env.name,
    description: env.description,
    image: env.image,
    repos: env.repos,
    setupCommand: env.setupCommand,
    isDefault: env.isDefault,
    updatedMs: env.updatedAtMs
  })
)

const GitHubStatusResultSchema = Schema.Struct({
  connected: Schema.Boolean,
  login: Schema.String,
  scopes: Schema.Array(Schema.String),
  needsReauth: Schema.Boolean,
  updatedMs: Schema.Number
})

const EnvironmentListItemSchema = Schema.Struct({
  id: Schema.String,
  envId: Schema.String,
  accountId: Schema.String,
  teamId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  envKind: Schema.optional(S.EnvironmentKindSchema),
  name: Schema.String,
  description: Schema.String,
  image: Schema.String,
  repos: Schema.Array(S.EnvironmentRepoSchema),
  setupCommand: Schema.String,
  networkingJson: Schema.optional(Schema.String),
  packagesJson: Schema.optional(Schema.String),
  envKeyDigest: Schema.optional(Schema.String),
  archivedAtMs: Schema.optional(Schema.Number),
  isDefault: Schema.Boolean,
  updatedMs: Schema.Number
})

const ProviderAccountLiveItemSchema = Schema.Struct({
  providerAccountId: Schema.String,
  accountId: Schema.String,
  teamId: Schema.optional(Schema.String),
  provider: S.ProviderKindSchema,
  label: Schema.String,
  authKind: S.ProviderAuthKindSchema,
  backend: Schema.optional(S.ProviderBackendSchema),
  executionScope: S.ProviderExecutionScopeSchema,
  desktopHostId: Schema.optional(Schema.String),
  desktopHostLabel: Schema.optional(Schema.String),
  identitySummary: Schema.String,
  availableModels: Schema.Array(S.ProviderModelInfoSchema),
  status: S.ProviderAccountStatusSchema,
  statusDetail: Schema.optional(Schema.String),
  resetAtMs: Schema.optional(Schema.Number),
  createdMs: Schema.Number,
  updatedMs: Schema.Number
})

const AgentRuntimeLiveItemSchema = Schema.Struct({
  runtimeId: Schema.String,
  accountId: Schema.String,
  teamId: Schema.optional(Schema.String),
  displayName: Schema.String,
  kind: S.AgentRuntimeKindSchema,
  registryAgentId: Schema.optional(Schema.String),
  transportConfig: S.AgentRuntimeTransportConfigSchema,
  hostScope: S.AgentRuntimeHostScopeSchema,
  desktopHostId: Schema.optional(Schema.String),
  capabilities: S.AgentRuntimeCapabilitiesSchema,
  status: S.AgentRuntimeStatusSchema,
  version: Schema.optional(Schema.String),
  managedPolicyLocked: Schema.Boolean,
  providerAccountId: Schema.optional(Schema.String),
  lastCheckedAtMs: Schema.optional(Schema.Number),
  lastError: Schema.optional(Schema.String),
  createdAtMs: Schema.Number,
  updatedAtMs: Schema.Number
})

export const providerAccountsListLiveQuery = LiveQuery.define({
  name: "providerAccounts:list",
  argsSchema: Schema.Struct({
    accountId: Schema.optional(Schema.String),
    teamId: Schema.optional(Schema.String)
  }),
  resultSchema: Schema.Array(ProviderAccountLiveItemSchema),
  authorize: (args, ctx: LiveQueryContext<D7LiveQueryActor>) =>
    authorizeAccountAndOptionalTeam(args.accountId, args.teamId, ctx),
  topics: (args, ctx: LiveQueryContext<D7LiveQueryActor>) => {
    const actorId = extractActorAccountId(ctx.actor) ?? args.accountId?.trim() ?? ""
    if (!actorId) return []
    const cleanTeam = args.teamId?.trim()
    return cleanTeam && cleanTeam.length > 0
      ? [`providers:list:${actorId}`, `providers:team:${cleanTeam}`]
      : [`providers:list:${actorId}`]
  },
  run: (args, ctx: LiveQueryContext<D7LiveQueryActor>) =>
    Effect.gen(function* () {
      const actorId = extractActorAccountId(ctx.actor)
      if (!actorId) {
        return yield* Effect.fail(
          new ProviderAccountsRepoError({
            message: "Authentication required",
            status: 403,
            code: "forbidden"
          })
        )
      }
      const db = yield* Db
      const repo = makeProviderAccountsRepo({ db })
      return yield* repo.listAccounts(actorId, args.teamId)
    })
})

export const githubGetStatusLiveQuery = LiveQuery.define({
  name: "github:getStatus",
  argsSchema: Schema.Struct({
    accountId: Schema.optional(Schema.String)
  }),
  resultSchema: GitHubStatusResultSchema,
  authorize: (args, ctx: LiveQueryContext<D7LiveQueryActor>) =>
    authorizeAccountAndOptionalTeam(args.accountId, undefined, ctx),
  topics: (args, ctx: LiveQueryContext<D7LiveQueryActor>) => {
    const actorId = extractActorAccountId(ctx.actor) ?? args.accountId?.trim() ?? ""
    return actorId ? [`github:status:${actorId}`] : []
  },
  run: (_args, ctx: LiveQueryContext<D7LiveQueryActor>) =>
    Effect.gen(function* () {
      const actorId = extractActorAccountId(ctx.actor)
      if (!actorId) {
        return yield* Effect.fail(
          new ProviderAccountsRepoError({
            message: "Authentication required",
            status: 403,
            code: "forbidden"
          })
        )
      }
      const db = yield* Db
      const repo = makeGitHubVaultRepo({ db })
      const status = yield* repo.getStatus(actorId)
      return {
        connected: status.connected,
        login: status.login,
        scopes: [...status.scopes],
        needsReauth: status.needsReauth,
        updatedMs: status.updatedMs
      }
    })
})

export const environmentsListLiveQuery = LiveQuery.define({
  name: "environments:list",
  argsSchema: Schema.Struct({
    accountId: Schema.optional(Schema.String),
    teamId: Schema.optional(Schema.String),
    projectId: Schema.optional(Schema.String),
    includeArchived: Schema.optional(Schema.Boolean)
  }),
  resultSchema: Schema.Array(EnvironmentListItemSchema),
  authorize: (args, ctx: LiveQueryContext<D7LiveQueryActor>) =>
    authorizeAccountAndOptionalTeam(args.accountId, args.teamId, ctx),
  topics: (args, ctx: LiveQueryContext<D7LiveQueryActor>) => {
    const actorId = extractActorAccountId(ctx.actor) ?? args.accountId?.trim() ?? ""
    if (!actorId) return []
    const cleanTeam = args.teamId?.trim()
    return cleanTeam && cleanTeam.length > 0
      ? [`environments:list:${actorId}`, `environments:team:${cleanTeam}`]
      : [`environments:list:${actorId}`]
  },
  run: (args, ctx: LiveQueryContext<D7LiveQueryActor>) =>
    Effect.gen(function* () {
      const actorId = extractActorAccountId(ctx.actor)
      if (!actorId) {
        return yield* Effect.fail(
          new ProviderAccountsRepoError({
            message: "Authentication required",
            status: 403,
            code: "forbidden"
          })
        )
      }
      const db = yield* Db
      const repo = makeEnvironmentsRepo({ db }, DEFAULT_LIVE_QUERY_ENV_PRESETS)
      const rows = yield* repo.list(actorId, {
        teamId: args.teamId,
        projectId: args.projectId,
        includeArchived: args.includeArchived
      })
      return rows.map((r) => ({
        id: r.envId,
        envId: r.envId,
        accountId: r.accountId,
        ...(r.teamId !== undefined ? { teamId: r.teamId } : {}),
        ...(r.projectId !== undefined ? { projectId: r.projectId } : {}),
        ...(r.envKind !== undefined ? { envKind: r.envKind } : {}),
        name: r.name,
        description: r.description,
        image: r.image,
        repos: [...r.repos],
        setupCommand: r.setupCommand,
        ...(r.networkingJson !== undefined ? { networkingJson: r.networkingJson } : {}),
        ...(r.packagesJson !== undefined ? { packagesJson: r.packagesJson } : {}),
        ...(r.envKeyDigest !== undefined ? { envKeyDigest: r.envKeyDigest } : {}),
        ...(r.archivedAtMs !== undefined ? { archivedAtMs: r.archivedAtMs } : {}),
        isDefault: r.isDefault,
        updatedMs: r.updatedMs
      }))
    })
})

export const agentRuntimesListLiveQuery = LiveQuery.define({
  name: "agentRuntimes:list",
  argsSchema: Schema.Struct({
    accountId: Schema.optional(Schema.String),
    teamId: Schema.optional(Schema.String),
    desktopHostId: Schema.optional(Schema.String)
  }),
  resultSchema: Schema.Array(AgentRuntimeLiveItemSchema),
  authorize: (args, ctx: LiveQueryContext<D7LiveQueryActor>) =>
    authorizeAccountAndOptionalTeam(args.accountId, args.teamId, ctx),
  topics: (args, ctx: LiveQueryContext<D7LiveQueryActor>) => {
    const actorId = extractActorAccountId(ctx.actor) ?? args.accountId?.trim() ?? ""
    if (!actorId) return []
    const cleanTeam = args.teamId?.trim()
    return cleanTeam && cleanTeam.length > 0
      ? [`runtimes:list:${actorId}`, `runtimes:team:${cleanTeam}`]
      : [`runtimes:list:${actorId}`]
  },
  run: (args, ctx: LiveQueryContext<D7LiveQueryActor>) =>
    Effect.gen(function* () {
      const actorId = extractActorAccountId(ctx.actor)
      if (!actorId) {
        return yield* Effect.fail(
          new ProviderAccountsRepoError({
            message: "Authentication required",
            status: 403,
            code: "forbidden"
          })
        )
      }
      const db = yield* Db
      const repo = makeAgentRuntimesRepo({ db })
      return yield* repo.list(actorId, {
        teamId: args.teamId,
        desktopHostId: args.desktopHostId
      })
    })
})

export const D7_LIVE_QUERIES: ReadonlyArray<AnyLiveQueryDefinition> = [
  providerAccountsListLiveQuery,
  githubGetStatusLiveQuery,
  environmentsListLiveQuery,
  agentRuntimesListLiveQuery
]
