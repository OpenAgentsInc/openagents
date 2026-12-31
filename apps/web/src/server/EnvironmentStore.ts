import { Db, type DbError, LiveQueryInvalidator } from "@openagentsinc/server-core/server"
import {
  builtInEnvironments,
  DEFAULT_ENV_ID,
  DEFAULT_SANDBOX_IMAGE,
  EMPTY_ENV_ID,
  ensureBuiltInEnvironments,
  filterEnvironmentsForContext,
  LEGACY_OPENAGENTS_ENV_ID,
  makeEnvironmentId,
  resolveActiveEnvironment,
  validateEnvironmentRepos,
  type EnvironmentRepo,
  type SandboxEnvironment,
  type UpsertEnvironmentRequest
} from "@openagentsinc/shared/environments.ts"
import { Context, Data, Effect, Layer, Option } from "effect"
import {
  type EnvironmentRowDoc,
  type EnvironmentSeedPreset,
  makeEnvironmentsRepo
} from "./domains/d7-d8-agents-vaults-ops/d7RuntimesAndEnvsRepo.ts"
import {
  createLazyMemoryEffuseDeps,
  type EffuseDomainDeps,
  type LegacyRpcClientLike,
  type LegacyRpcConfigLike,
  type LegacyRpcErrorLike,
  makeStructuralHttpRpcClient,
  resolveEffuseDbFromEnvOrContext
} from "./domains/d7-d8-agents-vaults-ops/dbRuntime.ts"

export const PSIONIC_CLOUD_AGENT_DAEMON_IMAGE = "psionic/daemon-server:latest" as const

export class EnvironmentStoreError extends Data.TaggedError("EnvironmentStoreError")<{
  readonly status: number
  readonly message: string
}> {
  constructor(message: string, status = 500) {
    super({ message, status })
  }
}

export interface EnvironmentStoreApi {
  readonly mode: "effuse" | "convex" | "memory"
  readonly list: (
    account: string,
    opts?: { readonly teamId?: string | null | undefined }
  ) => Effect.Effect<ReadonlyArray<SandboxEnvironment>, EnvironmentStoreError>
  readonly get: (
    account: string,
    id: string
  ) => Effect.Effect<SandboxEnvironment | null, EnvironmentStoreError>
  readonly getDefault: (
    account: string,
    teamId?: string | null | undefined
  ) => Effect.Effect<SandboxEnvironment, EnvironmentStoreError>
  readonly upsert: (
    account: string,
    req: UpsertEnvironmentRequest
  ) => Effect.Effect<SandboxEnvironment, EnvironmentStoreError>
  readonly remove: (account: string, id: string) => Effect.Effect<boolean, EnvironmentStoreError>
}

const isBuiltInId = (id: string) => id === EMPTY_ENV_ID || id === LEGACY_OPENAGENTS_ENV_ID

const BUILT_IN_ENV_PRESETS: ReadonlyArray<EnvironmentSeedPreset> = builtInEnvironments().map(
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

const normalizeUpsert = (
  req: UpsertEnvironmentRequest
): Effect.Effect<
  {
    readonly id: string
    readonly teamId: string | null | undefined
    readonly name: string
    readonly description: string
    readonly image: string
    readonly repos: ReadonlyArray<EnvironmentRepo>
    readonly setupCommand: string
    readonly isDefault: boolean
  },
  EnvironmentStoreError
> => {
  const name = req.name.trim()
  if (name.length === 0 || name.length > 64) {
    return Effect.fail(new EnvironmentStoreError("Environment name must be 1-64 characters.", 400))
  }
  const validated = validateEnvironmentRepos(req.repos)
  if (typeof validated === "string") {
    return Effect.fail(new EnvironmentStoreError(validated, 400))
  }
  const rawId = (req.id ?? "").trim()
  const id =
    rawId.length > 0 && /^[a-zA-Z0-9._-]{1,64}$/.test(rawId)
      ? rawId
      : makeEnvironmentId()
  const teamId: string | null | undefined =
    req.teamId === undefined
      ? undefined
      : req.teamId === null || req.teamId.trim().length === 0
        ? null
        : req.teamId.trim()
  const setupCommand = (req.setupCommand ?? "").trim().slice(0, 512)
  return Effect.succeed({
    id,
    teamId,
    name,
    description: (req.description ?? "").trim().slice(0, 240),
    image: (req.image ?? DEFAULT_SANDBOX_IMAGE).trim() || DEFAULT_SANDBOX_IMAGE,
    repos: validated,
    setupCommand,
    isDefault: Boolean(req.isDefault)
  })
}

const sortEnvs = (envs: ReadonlyArray<SandboxEnvironment>) =>
  [...envs].sort((a, b) => {
    if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1
    if (a.id === DEFAULT_ENV_ID) return -1
    if (b.id === DEFAULT_ENV_ID) return 1
    return b.updatedAtMs - a.updatedAtMs
  })

const rowDocToSandboxEnv = (doc: {
  readonly envId: string
  readonly teamId?: string | undefined
  readonly name: string
  readonly description: string
  readonly image: string
  readonly repos: ReadonlyArray<EnvironmentRepo>
  readonly setupCommand: string
  readonly isDefault: boolean
  readonly updatedMs: number
}): SandboxEnvironment => ({
  id: doc.envId,
  ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
  name: doc.name,
  description: doc.description,
  image: doc.image || DEFAULT_SANDBOX_IMAGE,
  repos: doc.repos.map((r) => ({
    slug: r.slug,
    ...(r.ref !== undefined ? { ref: r.ref } : {}),
    ...(r.dir !== undefined ? { dir: r.dir } : {})
  })),
  setupCommand: doc.setupCommand,
  isDefault: Boolean(doc.isDefault),
  builtIn: isBuiltInId(doc.envId),
  updatedAtMs: doc.updatedMs
})

const mapDbErr = (err: DbError): EnvironmentStoreError =>
  new EnvironmentStoreError(err.message, 503)

export class EnvironmentStore extends Context.Service<EnvironmentStore, EnvironmentStoreApi>()(
  "openagents/EnvironmentStore"
) {
  static readonly makeEffuseDb = (
    deps: EffuseDomainDeps & { readonly modeOverride?: "effuse" | "memory" | undefined }
  ): EnvironmentStoreApi => {
    const repo = makeEnvironmentsRepo(deps, BUILT_IN_ENV_PRESETS)

    const loadAllForAccount = (
      account: string
    ): Effect.Effect<ReadonlyArray<SandboxEnvironment>, EnvironmentStoreError> =>
      repo.list(account).pipe(
        Effect.map((rows) => sortEnvs(ensureBuiltInEnvironments(rows.map(rowDocToSandboxEnv)))),
        Effect.mapError(mapDbErr)
      )

    return EnvironmentStore.of({
      mode: deps.modeOverride ?? "effuse",
      list: (account, opts) =>
        loadAllForAccount(account).pipe(
          Effect.map((all) =>
            opts?.teamId !== undefined
              ? filterEnvironmentsForContext({
                  environments: all,
                  activeTeamId: opts.teamId
                })
              : all
          )
        ),
      get: (account, id) =>
        Effect.gen(function* () {
          if (id === LEGACY_OPENAGENTS_ENV_ID) return null
          const doc = yield* repo.get(account, id).pipe(Effect.mapError(mapDbErr))
          if (doc) return rowDocToSandboxEnv(doc)
          const all = yield* loadAllForAccount(account)
          return all.find((e) => e.id === id) ?? null
        }),
      getDefault: (account, teamId) =>
        loadAllForAccount(account).pipe(
          Effect.map((envs) => {
            const cleanTeamId = teamId?.trim() || null
            return resolveActiveEnvironment({
              environments: envs,
              activeEnvId: null,
              activeTeam: cleanTeamId ? { id: cleanTeamId, name: "" } : null,
              activeProject: null
            })
          })
        ),
      upsert: (account, req) =>
        Effect.gen(function* () {
          const norm = yield* normalizeUpsert(req)
          const existing = yield* repo.get(account, norm.id).pipe(Effect.mapError(mapDbErr))
          const builtIn = isBuiltInId(norm.id)
          const desc =
            norm.description ||
            existing?.description ||
            `Pre-cloned workspace (${norm.repos.length} ${norm.repos.length === 1 ? "repo" : "repos"})`
          const saved: EnvironmentRowDoc = yield* repo
            .upsert(account, {
              envId: norm.id,
              teamId: builtIn ? null : norm.teamId,
              name: norm.name,
              description: desc,
              image: norm.image,
              repos: norm.repos,
              setupCommand: norm.setupCommand,
              isDefault: norm.isDefault || (existing?.isDefault ?? false),
              updatedMs: Date.now()
            })
            .pipe(Effect.mapError(mapDbErr))
          return rowDocToSandboxEnv(saved)
        }),
      remove: (account, id) =>
        Effect.gen(function* () {
          if (isBuiltInId(id)) return false
          return yield* repo.remove(account, id, Date.now()).pipe(Effect.mapError(mapDbErr))
        })
    })
  }

  static readonly layerEffuseDb: Layer.Layer<EnvironmentStore, never, Db> = Layer.effect(
    EnvironmentStore,
    Effect.gen(function* () {
      const db = yield* Db
      const invOpt = yield* Effect.serviceOption(LiveQueryInvalidator)
      return EnvironmentStore.makeEffuseDb({
        db,
        liveQueryInvalidator: Option.getOrUndefined(invOpt)
      })
    })
  )

  static readonly makeMemory = (): EnvironmentStoreApi => {
    const lazy = createLazyMemoryEffuseDeps()
    return EnvironmentStore.makeEffuseDb({
      db: lazy.db,
      blobRegistry: lazy.blobRegistry,
      modeOverride: "memory"
    })
  }

  static readonly layerMemory = Layer.sync(EnvironmentStore, () => EnvironmentStore.makeMemory())

  /** @deprecated Legacy RPC shim retained for unmigrated mock tests; production uses `makeEffuseDb`. */
  static readonly makeConvex = (client: LegacyRpcClientLike): EnvironmentStoreApi => {
    interface ConvexEnvironmentDoc {
      readonly envId: string
      readonly teamId?: string | undefined
      readonly name: string
      readonly description: string
      readonly image: string
      readonly repos: ReadonlyArray<EnvironmentRepo>
      readonly setupCommand: string
      readonly isDefault: boolean
      readonly updatedMs: number
    }

    const mapConvexErr = (err: LegacyRpcErrorLike) =>
      new EnvironmentStoreError(err.message, err.status)

    const seedDefaultsIfEmpty = (
      account: string
    ): Effect.Effect<ReadonlyArray<SandboxEnvironment>, EnvironmentStoreError> =>
      Effect.gen(function* () {
        const docs = yield* client
          .query<ReadonlyArray<ConvexEnvironmentDoc>>("snapshots:listEnvironmentsInternal", {
            accountId: account
          })
          .pipe(Effect.mapError(mapConvexErr))
        if (docs.length > 0) {
          return sortEnvs(ensureBuiltInEnvironments(docs.map(rowDocToSandboxEnv)))
        }
        const seeded: Array<SandboxEnvironment> = []
        for (const env of builtInEnvironments()) {
          const saved = yield* client
            .mutation<ConvexEnvironmentDoc>("snapshots:upsertEnvironmentInternal", {
              accountId: account,
              envId: env.id,
              name: env.name,
              description: env.description,
              image: env.image,
              repos: env.repos,
              setupCommand: env.setupCommand,
              isDefault: env.isDefault
            })
            .pipe(Effect.mapError(mapConvexErr))
          seeded.push(rowDocToSandboxEnv(saved))
        }
        return sortEnvs(ensureBuiltInEnvironments(seeded))
      })

    return EnvironmentStore.of({
      mode: "convex",
      list: (account, opts) =>
        seedDefaultsIfEmpty(account).pipe(
          Effect.map((envs) =>
            opts?.teamId !== undefined
              ? filterEnvironmentsForContext({ environments: envs, activeTeamId: opts.teamId })
              : envs
          )
        ),
      get: (account, id) =>
        Effect.gen(function* () {
          if (id === LEGACY_OPENAGENTS_ENV_ID) return null
          const doc = yield* client
            .query<ConvexEnvironmentDoc | null>("snapshots:getEnvironmentInternal", {
              accountId: account,
              envId: id
            })
            .pipe(Effect.mapError(mapConvexErr))
          if (doc !== null) return rowDocToSandboxEnv(doc)
          const seeded = yield* seedDefaultsIfEmpty(account)
          return seeded.find((e) => e.id === id) ?? null
        }),
      getDefault: (account, teamId) =>
        seedDefaultsIfEmpty(account).pipe(
          Effect.map((envs) => {
            const cleanTeamId = teamId?.trim() || null
            return resolveActiveEnvironment({
              environments: envs,
              activeEnvId: null,
              activeTeam: cleanTeamId ? { id: cleanTeamId, name: "" } : null,
              activeProject: null
            })
          })
        ),
      upsert: (account, req) =>
        Effect.gen(function* () {
          const norm = yield* normalizeUpsert(req)
          const desc =
            norm.description ||
            `Pre-cloned workspace (${norm.repos.length} ${norm.repos.length === 1 ? "repo" : "repos"})`
          const builtIn = isBuiltInId(norm.id)
          const saved = yield* client
            .mutation<ConvexEnvironmentDoc>("snapshots:upsertEnvironmentInternal", {
              accountId: account,
              envId: norm.id,
              ...(!builtIn && typeof norm.teamId === "string" && norm.teamId.length > 0
                ? { teamId: norm.teamId }
                : !builtIn && norm.teamId === null
                  ? { teamId: "" }
                  : {}),
              name: norm.name,
              description: desc,
              image: norm.image,
              repos: norm.repos,
              setupCommand: norm.setupCommand,
              isDefault: norm.isDefault
            })
            .pipe(Effect.mapError(mapConvexErr))
          return rowDocToSandboxEnv(saved)
        }),
      remove: (account, id) =>
        Effect.gen(function* () {
          if (isBuiltInId(id)) return false
          return yield* client
            .mutation<boolean>("snapshots:removeEnvironmentInternal", {
              accountId: account,
              envId: id,
              fallbackDefaultEnvId: DEFAULT_ENV_ID
            })
            .pipe(Effect.mapError(mapConvexErr))
        })
    })
  }

  /** @deprecated Legacy RPC layer shim; production uses `layerEffuseDb` / `layerFromEnv`. */
  static readonly layerConvex = (config: LegacyRpcConfigLike): Layer.Layer<EnvironmentStore> =>
    Layer.sync(EnvironmentStore, () =>
      EnvironmentStore.makeConvex(makeStructuralHttpRpcClient(config))
    )

  static readonly layerFromEnv = Layer.effect(
    EnvironmentStore,
    Effect.gen(function* () {
      const resolved = yield* resolveEffuseDbFromEnvOrContext()
      return EnvironmentStore.makeEffuseDb({
        db: resolved.db,
        blobRegistry: resolved.blobRegistry,
        liveQueryInvalidator: resolved.liveQueryInvalidator,
        modeOverride: resolved.mode
      })
    })
  )
}
