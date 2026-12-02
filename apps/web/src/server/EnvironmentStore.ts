import { Context, Effect, Layer } from "effect"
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
import {
  ConvexAdminClient,
  type ConvexAdminClientApi,
  type ConvexAdminClientConfig,
  type ConvexAdminError,
  resolveConvexAdminEnv
} from "./ConvexAdminClient.ts"

export class EnvironmentStoreError {
  readonly _tag = "EnvironmentStoreError"
  readonly status: number
  readonly message: string
  constructor(message: string, status = 500) {
    this.message = message
    this.status = status
  }
}

export interface EnvironmentStoreApi {
  readonly mode: "convex" | "memory"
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

export class EnvironmentStore extends Context.Service<EnvironmentStore, EnvironmentStoreApi>()(
  "openagents/EnvironmentStore"
) {
  static readonly makeMemory = (): EnvironmentStoreApi => {
    const byAccount = new Map<string, Map<string, SandboxEnvironment>>()

    const ensureSeeded = (account: string): Map<string, SandboxEnvironment> => {
      let map = byAccount.get(account)
      if (!map) {
        map = new Map()
        for (const env of builtInEnvironments()) {
          map.set(env.id, env)
        }
        byAccount.set(account, map)
      }
      return map
    }

    const sortEnvs = (envs: ReadonlyArray<SandboxEnvironment>) =>
      [...envs].sort((a, b) => {
        if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1
        if (a.id === DEFAULT_ENV_ID) return -1
        if (b.id === DEFAULT_ENV_ID) return 1
        return b.updatedAtMs - a.updatedAtMs
      })

    return EnvironmentStore.of({
      mode: "memory",
      list: (account, opts) =>
        Effect.sync(() => {
          const all = sortEnvs(ensureBuiltInEnvironments(Array.from(ensureSeeded(account).values())))
          if (opts?.teamId !== undefined) {
            return filterEnvironmentsForContext({
              environments: all,
              activeTeamId: opts.teamId
            })
          }
          return all
        }),
      get: (account, id) =>
        Effect.sync(() => {
          if (id === LEGACY_OPENAGENTS_ENV_ID) return null
          return ensureSeeded(account).get(id) ?? null
        }),
      getDefault: (account, teamId) =>
        Effect.sync(() => {
          const envs = sortEnvs(ensureBuiltInEnvironments(Array.from(ensureSeeded(account).values())))
          const cleanTeamId = teamId?.trim() || null
          return resolveActiveEnvironment({
            environments: envs,
            activeEnvId: null,
            activeTeam: cleanTeamId ? { id: cleanTeamId, name: "" } : null,
            activeProject: null
          })
        }),
      upsert: (account, req) =>
        Effect.gen(function*() {
          const norm = yield* normalizeUpsert(req)
          const map = ensureSeeded(account)
          const now = Date.now()
          const existing = map.get(norm.id)
          const builtIn = isBuiltInId(norm.id)
          const nextTeamId: string | undefined = builtIn
            ? undefined
            : norm.teamId === null
              ? undefined
              : norm.teamId !== undefined
                ? norm.teamId
                : existing?.teamId ?? undefined
          const targetScopeKey = nextTeamId ?? ""
          if (norm.isDefault) {
            for (const [k, prev] of map) {
              if (prev.isDefault && k !== norm.id && (prev.teamId ?? "") === targetScopeKey) {
                map.set(k, { ...prev, isDefault: false })
              }
            }
          }
          const saved: SandboxEnvironment = {
            id: norm.id,
            ...(nextTeamId !== undefined ? { teamId: nextTeamId } : {}),
            name: norm.name,
            description:
              norm.description ||
              existing?.description ||
              `Pre-cloned workspace (${norm.repos.length} ${norm.repos.length === 1 ? "repo" : "repos"})`,
            image: norm.image,
            repos: [...norm.repos],
            setupCommand: norm.setupCommand,
            isDefault: norm.isDefault || (existing?.isDefault ?? false),
            builtIn,
            updatedAtMs: now
          }
          map.set(saved.id, saved)
          return saved
        }),
      remove: (account, id) =>
        Effect.sync(() => {
          if (isBuiltInId(id)) return false
          const map = ensureSeeded(account)
          const existed = map.delete(id)
          const hasPersonalDefault = Array.from(map.values()).some(
            (e) => e.isDefault && !(e.teamId && e.teamId.trim().length > 0)
          )
          if (existed && !hasPersonalDefault) {
            const def = map.get(DEFAULT_ENV_ID)
            if (def) map.set(DEFAULT_ENV_ID, { ...def, isDefault: true })
          }
          return existed
        })
    })
  }

  static readonly layerMemory = Layer.sync(EnvironmentStore, () => EnvironmentStore.makeMemory())

  static readonly makeConvex = (client: ConvexAdminClientApi): EnvironmentStoreApi => {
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

    const mapConvexErr = (err: ConvexAdminError) =>
      new EnvironmentStoreError(err.message, err.status)

    const docToEnv = (doc: ConvexEnvironmentDoc): SandboxEnvironment => ({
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
      isDefault: doc.isDefault,
      builtIn: isBuiltInId(doc.envId),
      updatedAtMs: doc.updatedMs
    })

    const sortEnvs = (envs: ReadonlyArray<SandboxEnvironment>) =>
      [...envs].sort((a, b) => {
        if (a.isDefault !== b.isDefault) return a.isDefault ? -1 : 1
        if (a.id === DEFAULT_ENV_ID) return -1
        if (b.id === DEFAULT_ENV_ID) return 1
        return b.updatedAtMs - a.updatedAtMs
      })

    const seedDefaultsIfEmpty = (
      account: string
    ): Effect.Effect<ReadonlyArray<SandboxEnvironment>, EnvironmentStoreError> =>
      Effect.gen(function*() {
        const docs = yield* client
          .query<ReadonlyArray<ConvexEnvironmentDoc>>("snapshots:listEnvironmentsInternal", {
            accountId: account
          })
          .pipe(Effect.mapError(mapConvexErr))
        if (docs.length > 0) {
          return sortEnvs(ensureBuiltInEnvironments(docs.map(docToEnv)))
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
          seeded.push(docToEnv(saved))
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
        Effect.gen(function*() {
          if (id === LEGACY_OPENAGENTS_ENV_ID) return null
          const doc = yield* client
            .query<ConvexEnvironmentDoc | null>("snapshots:getEnvironmentInternal", {
              accountId: account,
              envId: id
            })
            .pipe(Effect.mapError(mapConvexErr))
          if (doc !== null) return docToEnv(doc)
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
        Effect.gen(function*() {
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
          return docToEnv(saved)
        }),
      remove: (account, id) =>
        Effect.gen(function*() {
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

  static readonly layerConvex = (
    config: ConvexAdminClientConfig
  ): Layer.Layer<EnvironmentStore> =>
    Layer.sync(EnvironmentStore, () =>
      EnvironmentStore.makeConvex(ConvexAdminClient.make(config))
    )

  static readonly layerFromEnv = Layer.unwrap(
    Effect.sync(() => {
      const convex = resolveConvexAdminEnv()
      if (convex !== null) {
        return EnvironmentStore.layerConvex(convex)
      }
      return EnvironmentStore.layerMemory
    })
  )
}
