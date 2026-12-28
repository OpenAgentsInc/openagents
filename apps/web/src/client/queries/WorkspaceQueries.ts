import { Query } from "effect/ui"
import { Cause, Deferred, Effect, Exit, Layer, Option, Schema, Scope, Stream } from "effect"
import { isAdminEmail } from "@openagentsinc/shared/admin.ts"
import { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import { isNonEmptyConversation } from "@openagentsinc/shared/turn-recovery.ts"
import {
  DesktopHostsResponse,
  type DesktopAuditEntry,
  type DesktopGrantRecord,
  type DesktopHostPresence
} from "@openagentsinc/shared/desktop-host.ts"
import {
  builtInEnvironments,
  DEFAULT_PREBAKED_REPOS,
  ensureBuiltInEnvironments,
  SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import {
  emptyUsageSummary,
  NetworkUsageSummary,
  resolveActiveUsageTimeZone,
  UsageSummary
} from "@openagentsinc/shared/usage.ts"
import {
  ConvexBrowserClient,
  runClientQuery,
  watchClientQuery,
  type ConvexConnection
} from "../services/ConvexClientLayer.ts"
import {
  AuthMeWireSchema,
  ConversationsEnvelopeSchema,
  EnvironmentsEnvelopeSchema,
  HealthWireSchema,
  TeamsEnvelopeSchema
} from "../services/clientWireSchemas.ts"
import { LocalCache } from "../services/LocalCache.ts"
import { PlatformCapabilitiesQuery } from "../services/PlatformCapabilities.ts"
import {
  type ConvexConversationDoc,
  mapConvexConversations,
  mapConvexEnvironments
} from "../services/SharedSyncNormalizer.ts"
import {
  conversationsListHasVaultV2Ciphertext
} from "../services/kmsHydrationBridge.ts"

export { mapConvexConversations, mapConvexEnvironments }
import { DesktopQueriesWeb } from "./DesktopQueries.ts"
import {
  DiagnosticsQueriesBrowser,
  DiagnosticsQueriesSsr
} from "./DiagnosticsQueries.ts"
import {
  PublicProjectQueriesBrowser,
  PublicProjectQueriesSsr
} from "./PublicProjectQueries.ts"
import {
  ProviderAccountQueriesBrowser,
  ProviderAccountQueriesConvexBrowser,
  ProviderAccountQueriesSsr
} from "./ProviderAccountQueries.ts"
import {
  BrowserSessionQueriesBrowser,
  BrowserSessionQueriesSsr
} from "./BrowserSessionQueries.ts"
import {
  RuntimeQueriesBrowser,
  RuntimeQueriesSsr
} from "./RuntimeQueries.ts"
import {
  ProjectRecord,
  ProjectsListResponse,
  TeamDetails,
  TeamsListResponse
} from "@openagentsinc/shared/teams-projects.ts"
import {
  emptyIntrospectList,
  IntrospectListResponse,
  normalizeIntrospectList
} from "@openagentsinc/shared/introspect.ts"
import { WorkspaceDiffQuery, WorkspaceFileQuery, WorkspaceTreeQuery } from "./WorkspaceFileQueries.ts"
import { fetchJson, queryError, WorkspaceQueryError } from "./WorkspaceQueryError.ts"

export const CloudConnectionStatus = Schema.Literals([
  "connected",
  "sign_in_required",
  "offline"
])
export type CloudConnectionStatus = typeof CloudConnectionStatus.Type

export const CloudAccessState = Schema.Literals(["ready", "unauthenticated", "offline"])
export type CloudAccessState = typeof CloudAccessState.Type

export interface ClassifiedWorkspaceFailure {
  readonly kind: "unauthenticated" | "offline"
  readonly message: string
}

export const classifyWorkspaceQueryFailure = (
  cause: Cause.Cause<WorkspaceQueryError>
): ClassifiedWorkspaceFailure => {
  const errOpt = Cause.findErrorOption(cause)
  const err = Option.isSome(errOpt) ? errOpt.value : null
  const msg = err?.message ?? ""
  const isUnauthenticated =
    err?.status !== undefined
      ? err.status === 401 || err.status === 403
      : err?.code === "unauthenticated" ||
        /\b(401|403)\b|unauthenticated|authentication required/i.test(msg)
  if (isUnauthenticated) {
    return {
      kind: "unauthenticated",
      message: "Log in to your OpenAgents account to sync cloud workspaces."
    }
  }
  return {
    kind: "offline",
    message:
      msg.trim().length > 0
        ? msg
        : "Unable to reach OpenAgents Cloud. Check your connection and try again."
  }
}

/**
 * Shared reactive subscription holder for `Query.Service` consumers:
 * keeps a single live `EffuseLiveClientLayer` `watchQuery` stream alive inside
 * the Layer's `Scope`, updates `LocalCache` on every push, and serves instant cold-start
 * or hot-in-memory values with automatic REST fallback when live sync is unavailable.
 */
const makeReactiveQueryBridge = <T>(opts: {
  readonly scope: Scope.Scope
  readonly convex: typeof ConvexBrowserClient.Service
  readonly cache: typeof LocalCache.Service
  readonly readCache: (accountId: string) => Effect.Effect<T | null>
  readonly writeCache: (accountId: string, value: T) => Effect.Effect<void>
  readonly subscribe: (conn: ConvexConnection) => Stream.Stream<T, unknown>
  readonly restFallback: () => Effect.Effect<T, WorkspaceQueryError>
  readonly isSignedOut?: (() => Effect.Effect<boolean>) | undefined
}) => {
  let activeAccountId: string | null = null
  let activeClient: ConvexConnection["client"] | null = null
  let latestValue: T | null = null
  let subScope: Scope.Closeable | null = null
  let firstEmission: Deferred.Deferred<Option.Option<T>> | null = null
  let hadSubscriptionReset = false

  const stopSubscription = (): Effect.Effect<void> =>
    Effect.gen(function*() {
      const prevScope = subScope
      if (prevScope !== null || activeAccountId !== null || activeClient !== null) {
        hadSubscriptionReset = true
      }
      subScope = null
      activeAccountId = null
      activeClient = null
      latestValue = null
      firstEmission = null
      if (prevScope !== null) {
        yield* Scope.close(prevScope, Exit.void).pipe(Effect.ignore)
      }
    })

  const ensureSubscription = (
    conn: ConvexConnection
  ): Effect.Effect<Deferred.Deferred<Option.Option<T>>> =>
    Effect.gen(function*() {
      if (
        activeAccountId === conn.accountId &&
        activeClient === conn.client &&
        subScope !== null &&
        firstEmission !== null
      ) {
        return firstEmission
      }
      yield* stopSubscription()
      const childScope = yield* Scope.fork(opts.scope)
      const deferred = yield* Deferred.make<Option.Option<T>>()
      activeAccountId = conn.accountId
      activeClient = conn.client
      subScope = childScope
      firstEmission = deferred

      const liveStream = opts.subscribe(conn).pipe(
        Stream.tap((value) =>
          Effect.gen(function*() {
            if (activeAccountId !== conn.accountId || activeClient !== conn.client) return
            latestValue = value
            yield* Deferred.succeed(deferred, Option.some(value)).pipe(Effect.ignore)
            yield* opts.writeCache(conn.accountId, value).pipe(Effect.ignore)
          })
        ),
        Stream.runDrain,
        Effect.ensuring(
          Deferred.succeed(deferred, Option.none()).pipe(Effect.ignore)
        ),
        Effect.catch(() =>
          Effect.gen(function*() {
            yield* Deferred.succeed(deferred, Option.none()).pipe(Effect.ignore)
            if (
              activeAccountId === conn.accountId &&
              activeClient === conn.client &&
              latestValue === null
            ) {
              subScope = null
              activeAccountId = null
              activeClient = null
            }
          })
        )
      )

      yield* Effect.forkIn(liveStream, childScope)
      return deferred
    })

  const read = (): Effect.Effect<T, WorkspaceQueryError> =>
    Effect.gen(function*() {
      const conn = yield* opts.convex.getClient()
      if (conn === null) {
        yield* stopSubscription()
        if (opts.isSignedOut !== undefined && (yield* opts.isSignedOut())) {
          return yield* Effect.fail(
            queryError(
              "Log in to your OpenAgents account to sync cloud workspaces.",
              401,
              "unauthenticated"
            )
          )
        }
        const hintedAccount = yield* opts.cache.getLastAccountId()
        const rest = yield* opts.restFallback().pipe(Effect.result)
        if (rest._tag === "Success") {
          if (hintedAccount !== null) {
            yield* opts.writeCache(hintedAccount, rest.success).pipe(Effect.ignore)
          }
          return rest.success
        }
        if (hintedAccount !== null) {
          const cached = yield* opts.readCache(hintedAccount)
          if (cached !== null) return cached
        }
        return yield* Effect.fail(rest.failure)
      }

      yield* opts.cache.setLastAccountId(conn.accountId).pipe(Effect.ignore)

      if (
        activeAccountId === conn.accountId &&
        activeClient === conn.client &&
        latestValue !== null
      ) {
        return latestValue
      }

      const deferred = yield* ensureSubscription(conn)
      if (!hadSubscriptionReset) {
        const cached = yield* opts.readCache(conn.accountId)
        if (cached !== null) {
          return cached
        }
      }

      const first = yield* Deferred.await(deferred).pipe(
        Effect.timeoutOption("2500 millis"),
        Effect.map((opt) => (Option.isSome(opt) ? opt.value : Option.none<T>()))
      )
      if (Option.isSome(first)) {
        hadSubscriptionReset = false
        return first.value
      }
      const cached = yield* opts.readCache(conn.accountId)
      if (cached !== null) {
        return cached
      }
      return yield* opts.restFallback()
    })

  return { read, stopSubscription }
}

export const ControlPlaneHealth = Schema.Struct({
  ok: Schema.Boolean,
  controlPlaneOk: Schema.Boolean,
  storageMode: Schema.String,
  backendMode: Schema.String,
  workerLabel: Schema.String,
  activeSessions: Schema.Number,
  cachedRepos: Schema.Array(Schema.String)
})
export type ControlPlaneHealth = typeof ControlPlaneHealth.Type

export const AuthStatusResult = Schema.Struct({
  checked: Schema.Boolean,
  authenticated: Schema.Boolean,
  signedIn: Schema.Boolean,
  isAdmin: Schema.Boolean,
  apiConsoleOnly: Schema.optional(Schema.Boolean),
  apiConsoleLaunch: Schema.optional(Schema.Boolean),
  simpleDec14Launch: Schema.optional(Schema.Boolean),
  launchStarterClaimed: Schema.optional(Schema.Boolean),
  thirdPartyLinked: Schema.optional(Schema.Boolean),
  needsThirdPartyLink: Schema.optional(Schema.Boolean),
  authRequired: Schema.Boolean,
  workosEnabled: Schema.Boolean,
  accountId: Schema.optional(Schema.NullOr(Schema.String)),
  label: Schema.String,
  email: Schema.NullOr(Schema.String),
  githubConnected: Schema.Boolean,
  githubNeedsReauth: Schema.Boolean,
  githubLogin: Schema.NullOr(Schema.String),
  githubScopes: Schema.Array(Schema.String),
  cloudStatus: Schema.optional(CloudConnectionStatus)
})
export type AuthStatusResult = typeof AuthStatusResult.Type

export class AuthStatusQuery extends Query.Service<AuthStatusQuery>()(
  "openagents/AuthStatusQuery",
  {
    args: { refresh: Schema.Number },
    success: AuthStatusResult,
    error: WorkspaceQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(() =>
    fetchJson("/api/auth/me", AuthMeWireSchema).pipe(
      Effect.map((raw) => {
        const principal = raw.principal ?? {}
        const github = raw.github ?? {}
        const email = typeof principal.email === "string" ? principal.email : null
        const accountId =
          typeof principal.accountId === "string" && principal.accountId.trim().length > 0
            ? principal.accountId.trim()
            : null
        return {
          checked: true,
          authenticated: raw.authenticated === true,
          signedIn: raw.signedIn === true,
          isAdmin: raw.isAdmin === true || isAdminEmail(email),
          apiConsoleOnly: raw.apiConsoleOnly === true,
          apiConsoleLaunch: raw.apiConsoleLaunch === true,
          simpleDec14Launch: raw.simpleDec14Launch === true,
          launchStarterClaimed: raw.launchStarterClaimed === true,
          thirdPartyLinked: raw.thirdPartyLinked === true,
          needsThirdPartyLink: raw.needsThirdPartyLink === true,
          authRequired: raw.mode === "required",
          workosEnabled: raw.workosEnabled === true,
          accountId,
          label: typeof principal.label === "string" ? principal.label : "",
          email,
          githubConnected: github.connected === true,
          githubNeedsReauth: github.needsReauth === true,
          githubLogin: typeof github.login === "string" ? github.login : null,
          githubScopes: [...(github.scopes ?? [])]
        }
      })
    )
  )
  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({
      checked: false,
      authenticated: true,
      signedIn: false,
      isAdmin: false,
      apiConsoleOnly: false,
      apiConsoleLaunch: false,
      simpleDec14Launch: false,
      launchStarterClaimed: false,
      thirdPartyLinked: false,
      needsThirdPartyLink: false,
      authRequired: false,
      workosEnabled: false,
      label: "",
      email: null,
      githubConnected: false,
      githubNeedsReauth: false,
      githubLogin: null,
      githubScopes: []
    })
  )
}

export const EnvironmentsListResult = Schema.Struct({
  environments: Schema.Array(SandboxEnvironment),
  cachedRepos: Schema.Array(Schema.String)
})
export type EnvironmentsListResult = typeof EnvironmentsListResult.Type

export const fetchEnvironmentsRest = (): Effect.Effect<EnvironmentsListResult, WorkspaceQueryError> =>
  fetchJson("/api/environments", EnvironmentsEnvelopeSchema).pipe(
    Effect.map((data) => ({
      environments: [...ensureBuiltInEnvironments(data.environments ?? [])],
      cachedRepos: [...(data.cachedRepos ?? [])]
    }))
  )

export class EnvironmentsQuery extends Query.Service<EnvironmentsQuery>()(
  "openagents/EnvironmentsQuery",
  {
    args: { refresh: Schema.Number },
    success: EnvironmentsListResult,
    error: WorkspaceQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(() => fetchEnvironmentsRest())

  static readonly layerConvex: Layer.Layer<
    EnvironmentsQuery,
    never,
    ConvexBrowserClient | LocalCache
  > = this.toLayer(
    Effect.gen(function*() {
      const scope = yield* Scope.Scope
      const convex = yield* ConvexBrowserClient
      const cache = yield* LocalCache
      const bridge = makeReactiveQueryBridge<EnvironmentsListResult>({
        scope,
        convex,
        cache,
        readCache: (accountId) =>
          cache.getEnvironments(accountId).pipe(
            Effect.map((envs) =>
              envs !== null
                ? {
                  environments: [...ensureBuiltInEnvironments(envs)],
                  cachedRepos: DEFAULT_PREBAKED_REPOS.map((r) => r.slug)
                }
                : null
            )
          ),
        writeCache: (accountId, result) =>
          cache.setEnvironments(accountId, result.environments),
        subscribe: (conn) =>
          watchClientQuery<Parameters<typeof mapConvexEnvironments>[0]>(
            conn,
            "environments:list"
          ).pipe(Stream.map(mapConvexEnvironments)),
        restFallback: fetchEnvironmentsRest
      })
      yield* Effect.addFinalizer(() => bridge.stopSubscription())
      return () => bridge.read()
    })
  )

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({
      environments: [...builtInEnvironments()],
      cachedRepos: DEFAULT_PREBAKED_REPOS.map((r) => r.slug)
    })
  )
}

export const ConversationsListResult = Schema.Struct({
  conversations: Schema.Array(ConversationSummary),
  confirmed: Schema.optional(Schema.Boolean)
})
export type ConversationsListResult = typeof ConversationsListResult.Type

export const fetchConversationsRest = (opts?: {
  readonly archived?: boolean | undefined
  readonly teamId?: string | null | undefined
  readonly projectId?: string | null | undefined
}): Effect.Effect<ConversationsListResult, WorkspaceQueryError> => {
  const qs = new URLSearchParams()
  qs.set("nonEmpty", "true")
  if (opts?.archived === true) {
    qs.set("archived", "true")
    qs.set("includeArchived", "1")
  }
  if (opts?.teamId && opts.teamId.trim().length > 0) qs.set("teamId", opts.teamId.trim())
  if (opts?.projectId && opts.projectId.trim().length > 0) qs.set("projectId", opts.projectId.trim())
  const suffix = qs.toString()
  const url = suffix.length > 0 ? `/api/v1/conversations?${suffix}` : "/api/v1/conversations"
  return fetchJson(url, ConversationsEnvelopeSchema).pipe(
    Effect.map((data) => ({
      conversations: (data.conversations ?? []).filter((conv) => {
        if (!isNonEmptyConversation(conv)) return false
        if (opts?.archived === true) return conv.archived === true
        if (opts?.archived === false) return conv.archived !== true
        return true
      }),
      confirmed: true
    }))
  )
}

export class ConversationsQuery extends Query.Service<ConversationsQuery>()(
  "openagents/ConversationsQuery",
  {
    args: {
      refresh: Schema.Number,
      teamId: Schema.optional(Schema.NullOr(Schema.String)),
      projectId: Schema.optional(Schema.NullOr(Schema.String))
    },
    success: ConversationsListResult,
    error: WorkspaceQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(({ teamId, projectId }) =>
    fetchConversationsRest({ teamId, projectId })
  )

  static readonly layerConvex: Layer.Layer<
    ConversationsQuery,
    never,
    ConvexBrowserClient | LocalCache
  > = this.toLayer(
    Effect.gen(function*() {
      const scope = yield* Scope.Scope
      const convex = yield* ConvexBrowserClient
      const cache = yield* LocalCache
      const bridge = makeReactiveQueryBridge<ConversationsListResult>({
        scope,
        convex,
        cache,
        readCache: (accountId) =>
          cache.getConversations(accountId).pipe(
            Effect.map((conversations) =>
              conversations !== null
                ? { conversations: conversations.filter((conv) => isNonEmptyConversation(conv)) }
                : null
            )
          ),
        writeCache: (accountId, result) =>
          cache.setConversations(accountId, result.conversations),
        subscribe: (conn) =>
          watchClientQuery<ReadonlyArray<ConvexConversationDoc>>(
            conn,
            "conversations:list",
            { archived: false }
          ).pipe(
              Stream.mapEffect((raw) =>
                conversationsListHasVaultV2Ciphertext(raw)
                  ? fetchConversationsRest({ archived: false }).pipe(
                      Effect.catch(() => Effect.succeed(mapConvexConversations(raw)))
                    )
                  : Effect.succeed(mapConvexConversations(raw))
              )
            ),
        restFallback: () => fetchConversationsRest()
      })
      yield* Effect.addFinalizer(() => bridge.stopSubscription())
      return ({ teamId, projectId }) => {
        const cleanTeam = teamId?.trim() || ""
        const cleanProject = projectId?.trim() || ""
        if (cleanTeam.length === 0 && cleanProject.length === 0) {
          return bridge.read()
        }
        return Effect.gen(function*() {
          const conn = yield* convex.getClient()
          if (conn === null) {
            return yield* fetchConversationsRest({ teamId: cleanTeam || null, projectId: cleanProject || null })
          }
          return yield* runClientQuery<ReadonlyArray<ConvexConversationDoc>>(
            conn,
            "conversations:list",
            {
              archived: false,
              ...(cleanTeam.length > 0 ? { teamId: cleanTeam } : {}),
              ...(cleanProject.length > 0 ? { projectId: cleanProject } : {})
            }
          ).pipe(
              Effect.flatMap((raw) =>
                conversationsListHasVaultV2Ciphertext(raw)
                  ? fetchConversationsRest({
                      archived: false,
                      teamId: cleanTeam || null,
                      projectId: cleanProject || null
                    }).pipe(Effect.catch(() => Effect.succeed(mapConvexConversations(raw))))
                  : Effect.succeed(mapConvexConversations(raw))
              ),
              Effect.catch(() =>
                fetchConversationsRest({ teamId: cleanTeam || null, projectId: cleanProject || null })
              )
            )
        })
      }
    })
  )

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({ conversations: [], confirmed: false })
  )
}

export class ConversationsStreamQuery extends Query.StreamService<ConversationsStreamQuery>()(
  "openagents/ConversationsStreamQuery",
  {
    args: {
      archived: Schema.optional(Schema.Boolean),
      refresh: Schema.optional(Schema.Number),
      teamId: Schema.optional(Schema.NullOr(Schema.String)),
      projectId: Schema.optional(Schema.NullOr(Schema.String))
    },
    success: ConversationsListResult,
    error: WorkspaceQueryError,
    idleTimeToLive: "0 millis"
  }
) {
  static readonly layerConvex: Layer.Layer<
    ConversationsStreamQuery,
    never,
    ConvexBrowserClient | LocalCache
  > = this.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      const cache = yield* LocalCache
      return ({ archived, teamId, projectId }) => {
        const cleanTeam = teamId?.trim() || ""
        const cleanProject = projectId?.trim() || ""
        const usePersonalCache =
          archived !== true && cleanTeam.length === 0 && cleanProject.length === 0
        const restArgs = {
          ...(archived !== undefined ? { archived } : { archived: false }),
          teamId: cleanTeam || null,
          projectId: cleanProject || null
        }
        return Stream.unwrap(
          Effect.gen(function*() {
            const hinted = usePersonalCache ? yield* cache.getLastAccountId() : null
            const cached =
              hinted !== null ? yield* cache.getConversations(hinted) : null

            const live = Stream.unwrap(
              Effect.gen(function*() {
                const conn = yield* convex.getClient()
                if (conn === null) {
                  return Stream.fromEffect(fetchConversationsRest(restArgs))
                }
                yield* cache.setLastAccountId(conn.accountId).pipe(Effect.ignore)
                return watchClientQuery<ReadonlyArray<ConvexConversationDoc>>(
                  conn,
                  "conversations:list",
                  {
                    ...(archived !== undefined ? { archived } : { archived: false }),
                    ...(cleanTeam.length > 0 ? { teamId: cleanTeam } : {}),
                    ...(cleanProject.length > 0 ? { projectId: cleanProject } : {})
                  }
                ).pipe(
                    Stream.mapEffect((raw) =>
                      conversationsListHasVaultV2Ciphertext(raw)
                        ? fetchConversationsRest(restArgs).pipe(
                            Effect.catch(() => Effect.succeed(mapConvexConversations(raw)))
                          )
                        : Effect.succeed(mapConvexConversations(raw))
                    ),
                    Stream.tap((res) =>
                      usePersonalCache
                        ? cache.setConversations(conn.accountId, res.conversations).pipe(Effect.ignore)
                        : Effect.void
                    ),
                    Stream.catch(() => Stream.fromEffect(fetchConversationsRest(restArgs)))
                  )
              })
            )

            const cachedNonEmpty =
              cached !== null ? cached.filter((conv) => isNonEmptyConversation(conv)) : []

            return cachedNonEmpty.length > 0
              ? Stream.concat(
                Stream.succeed({
                  conversations: cachedNonEmpty,
                  confirmed: false
                }),
                live
              )
              : live
          })
        )
      }
    })
  )

  static readonly layerBrowser = this.toLayer(({ archived, teamId, projectId }) =>
    Stream.fromEffect(
      fetchConversationsRest({
        ...(archived !== undefined ? { archived } : { archived: false }),
        teamId,
        projectId
      })
    )
  )

  static readonly layerSsr = this.toLayer(() =>
    Stream.succeed({ conversations: [], confirmed: false })
  )
}

export class HealthQuery extends Query.Service<HealthQuery>()(
  "openagents/HealthQuery",
  {
    args: { refresh: Schema.Number },
    success: ControlPlaneHealth,
    error: WorkspaceQueryError,
    staleTime: "10 seconds"
  }
) {
  static readonly layerBrowser = this.toLayer(() =>
    fetchJson("/api/health", HealthWireSchema).pipe(
      Effect.map((raw) => {
        const worker = raw.worker ?? {}
        return {
          ok: raw.ok === true,
          controlPlaneOk: raw.controlPlaneOk !== false,
          storageMode: typeof raw.storageMode === "string" ? raw.storageMode : "memory",
          backendMode: typeof raw.backendMode === "string" ? raw.backendMode : "unattached",
          workerLabel: typeof worker.label === "string" ? worker.label : "Control plane ready",
          activeSessions: typeof raw.activeSessions === "number" ? raw.activeSessions : 0,
          cachedRepos: [...(raw.cachedRepos ?? [])]
        }
      })
    )
  )
  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({
      ok: false,
      controlPlaneOk: true,
      storageMode: "memory",
      backendMode: "unattached",
      workerLabel: "Control plane ready",
      activeSessions: 0,
      cachedRepos: []
    })
  )
}

const fetchDesktopHostsRest = (): Effect.Effect<DesktopHostsResponse, WorkspaceQueryError> =>
  fetchJson("/api/desktop/hosts", DesktopHostsResponse)

const mapConvexDesktopHosts = (
  summaries: ReadonlyArray<{
    readonly host: {
      readonly hostId: string
      readonly accountId: string
      readonly label: string
      readonly hostname: string
      readonly platform: string
      readonly arch: string
      readonly generation: number
      readonly epoch: number
      readonly workspaceRoots: ReadonlyArray<string>
      readonly capabilities: ReadonlyArray<string>
      readonly lastSeenMs: number
      readonly updatedMs: number
      readonly swarmSummary?: DesktopHostPresence["swarmSummary"]
    }
    readonly online: boolean
    readonly activeGrants: ReadonlyArray<{
      readonly grantId: string
      readonly accountId: string
      readonly hostId: string
      readonly rights: ReadonlyArray<"observe" | "consult_read" | "operate" | "terminal">
      readonly workspaceRoots: ReadonlyArray<string>
      readonly epoch: number
      readonly issuedMs: number
      readonly expiresMs: number
      readonly revokedMs?: number | undefined
    }>
  }>,
  auditDocs: ReadonlyArray<{
    readonly accountId: string
    readonly hostId: string
    readonly grantId: string
    readonly execId: string
    readonly action: string
    readonly command: string
    readonly cwd: string
    readonly outcome: string
    readonly refusalCode: string
    readonly exitCode: number | null
    readonly durationMs: number | null
    readonly createdMs: number
  }>
): DesktopHostsResponse => {
  const hosts: Array<DesktopHostPresence> = summaries.map((s) => ({
    id: s.host.hostId,
    accountId: s.host.accountId,
    label: s.host.label,
    hostname: s.host.hostname,
    platform: s.host.platform,
    arch: s.host.arch,
    generation: s.host.generation,
    epoch: s.host.epoch,
    workspaceRoots: [...s.host.workspaceRoots],
    capabilities: [...s.host.capabilities],
    online: s.online,
    lastSeenMs: s.host.lastSeenMs,
    updatedAtMs: s.host.updatedMs,
    ...(s.host.swarmSummary !== undefined ? { swarmSummary: s.host.swarmSummary } : {}),
    activeGrants: s.activeGrants.map(
      (g): DesktopGrantRecord => ({
        id: g.grantId,
        accountId: g.accountId,
        hostId: g.hostId,
        rights: [...g.rights],
        workspaceRoots: [...g.workspaceRoots],
        epoch: g.epoch,
        issuedAtMs: g.issuedMs,
        expiresAtMs: g.expiresMs,
        revokedAtMs: g.revokedMs ?? null
      })
    )
  }))
  const audit: Array<DesktopAuditEntry> = auditDocs.map((a, idx) => ({
    id: idx + 1,
    accountId: a.accountId,
    hostId: a.hostId,
    grantId: a.grantId,
    requestId: a.execId,
    action: a.action,
    command: a.command,
    cwd: a.cwd,
    outcome: a.outcome,
    refusalCode: a.refusalCode,
    exitCode: a.exitCode,
    durationMs: a.durationMs,
    createdAtMs: a.createdMs
  }))
  return { hosts, audit }
}

export class DesktopHostsQuery extends Query.Service<DesktopHostsQuery>()(
  "openagents/DesktopHostsQuery",
  {
    args: { refresh: Schema.Number },
    success: DesktopHostsResponse,
    error: WorkspaceQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(() => fetchDesktopHostsRest())

  static readonly makeLayerConvex = (opts?: {
    readonly isSignedOut?: (() => Effect.Effect<boolean>) | undefined
  }): Layer.Layer<
    DesktopHostsQuery,
    never,
    ConvexBrowserClient | LocalCache
  > =>
    this.toLayer(
      Effect.gen(function*() {
        const scope = yield* Scope.Scope
        const convex = yield* ConvexBrowserClient
        const cache = yield* LocalCache
        const bridge = makeReactiveQueryBridge<DesktopHostsResponse>({
          scope,
          convex,
          cache,
          readCache: (accountId) => cache.getDesktopHosts(accountId),
          writeCache: (accountId, data) => cache.setDesktopHosts(accountId, data),
          subscribe: (conn) =>
            watchClientQuery<Parameters<typeof mapConvexDesktopHosts>[0]>(
              conn,
              "desktop:listHosts"
            ).pipe(
              Stream.mapEffect((summaries) =>
                runClientQuery<Parameters<typeof mapConvexDesktopHosts>[1]>(
                  conn,
                  "desktop:listAudit",
                  { limit: 50 }
                ).pipe(
                  Effect.orElseSucceed((): Parameters<typeof mapConvexDesktopHosts>[1] => []),
                  Effect.map((audit) => mapConvexDesktopHosts(summaries, audit))
                )
              )
            ),
          restFallback: fetchDesktopHostsRest,
          isSignedOut: opts?.isSignedOut
        })
        yield* Effect.addFinalizer(() => bridge.stopSubscription())
        return () => bridge.read()
      })
    )

  static readonly layerConvex: Layer.Layer<
    DesktopHostsQuery,
    never,
    ConvexBrowserClient | LocalCache
  > = DesktopHostsQuery.makeLayerConvex()

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({ hosts: [], audit: [] })
  )
}

// ---- Reactive v1 Teams, Projects & Account Balance Projections ----

export const ProjectSummary = ProjectRecord
export type ProjectSummary = ProjectRecord

export const ProjectsListResult = ProjectsListResponse
export type ProjectsListResult = ProjectsListResponse

const fetchTeamsRest = (): Effect.Effect<TeamsListResponse, WorkspaceQueryError> =>
  fetchJson("/api/teams", TeamsEnvelopeSchema).pipe(
    Effect.map((data) => ({
      teams: [...(data.teams ?? [])],
      pendingInvitations: [...(data.pendingInvitations ?? [])]
    }))
  )

const fetchTeamDetailsRest = (
  teamId: string
): Effect.Effect<TeamDetails | null, WorkspaceQueryError> =>
  fetchJson(`/api/teams/${encodeURIComponent(teamId)}`, TeamDetails).pipe(
    Effect.catch((err) => (err.status === 404 ? Effect.succeed(null) : Effect.fail(err)))
  )

export class TeamsQuery extends Query.Service<TeamsQuery>()(
  "openagents/TeamsQuery",
  {
    args: { refresh: Schema.Number },
    success: TeamsListResponse,
    error: WorkspaceQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(() => fetchTeamsRest())

  static readonly makeLayerConvex = (opts?: {
    readonly isSignedOut?: (() => Effect.Effect<boolean>) | undefined
  }): Layer.Layer<
    TeamsQuery,
    never,
    ConvexBrowserClient | LocalCache
  > =>
    this.toLayer(
      Effect.gen(function*() {
        const scope = yield* Scope.Scope
        const convex = yield* ConvexBrowserClient
        const cache = yield* LocalCache
        const bridge = makeReactiveQueryBridge<TeamsListResponse>({
          scope,
          convex,
          cache,
          readCache: () => Effect.succeed(null),
          writeCache: () => Effect.void,
          subscribe: (conn) =>
            watchClientQuery<{
              readonly teams: ReadonlyArray<TeamsListResponse["teams"][number]>
              readonly pendingInvitations: ReadonlyArray<TeamsListResponse["pendingInvitations"][number]>
            }>(conn, "teams:list").pipe(
              Stream.map((bundle): TeamsListResponse => ({
                teams: [...bundle.teams],
                pendingInvitations: [...bundle.pendingInvitations]
              }))
            ),
          restFallback: fetchTeamsRest,
          isSignedOut: opts?.isSignedOut
        })
        yield* Effect.addFinalizer(() => bridge.stopSubscription())
        return () => bridge.read()
      })
    )

  static readonly layerConvex: Layer.Layer<
    TeamsQuery,
    never,
    ConvexBrowserClient | LocalCache
  > = TeamsQuery.makeLayerConvex()

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({ teams: [], pendingInvitations: [], confirmed: false })
  )
}

export class TeamDetailsQuery extends Query.Service<TeamDetailsQuery>()(
  "openagents/TeamDetailsQuery",
  {
    args: {
      teamId: Schema.NullOr(Schema.String),
      refresh: Schema.Number
    },
    success: Schema.NullOr(TeamDetails),
    error: WorkspaceQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(({ teamId }) => {
    const clean = teamId?.trim() ?? ""
    if (clean.length === 0) return Effect.succeed(null)
    return fetchTeamDetailsRest(clean)
  })

  static readonly makeLayerConvex = (opts?: {
    readonly isSignedOut?: (() => Effect.Effect<boolean>) | undefined
  }): Layer.Layer<TeamDetailsQuery, never, ConvexBrowserClient> =>
    this.toLayer(
      Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        return ({ teamId }) => {
          const clean = teamId?.trim() ?? ""
          if (clean.length === 0) return Effect.succeed(null)
          return Effect.gen(function*() {
            const conn = yield* convex.getClient()
            if (conn === null) {
              if (opts?.isSignedOut !== undefined && (yield* opts.isSignedOut())) {
                return yield* Effect.fail(
                  queryError(
                    "Log in to your OpenAgents account to sync cloud workspaces.",
                    401,
                    "unauthenticated"
                  )
                )
              }
              return yield* fetchTeamDetailsRest(clean)
            }
            return yield* runClientQuery<TeamDetails | null>(conn, "teams:get", {
              teamId: clean
            }).pipe(
                Effect.map((res): TeamDetails | null =>
                  res !== null
                    ? {
                      team: res.team,
                      members: [...res.members],
                      invitations: [...res.invitations],
                      currentUserRole: res.currentUserRole
                    }
                    : null
                ),
                Effect.catch(() => fetchTeamDetailsRest(clean))
              )
          })
        }
      })
    )

  static readonly layerConvex: Layer.Layer<TeamDetailsQuery, never, ConvexBrowserClient> =
    TeamDetailsQuery.makeLayerConvex()

  static readonly layerSsr = this.toLayer(() => Effect.succeed(null))
}

export const AccountBalanceSummary = Schema.Struct({
  accountId: Schema.String,
  paidMsat: Schema.Number,
  promoMicros: Schema.Number,
  promoNearestExpiryMs: Schema.NullOr(Schema.Number),
  updatedAtMs: Schema.Number
})
export type AccountBalanceSummary = typeof AccountBalanceSummary.Type

export const AccountBalanceResult = Schema.Struct({
  balance: Schema.NullOr(AccountBalanceSummary)
})
export type AccountBalanceResult = typeof AccountBalanceResult.Type

export class AccountBalancesQuery extends Query.StreamService<AccountBalancesQuery>()(
  "openagents/AccountBalancesQuery",
  {
    args: {
      refresh: Schema.Number,
      teamId: Schema.optional(Schema.NullOr(Schema.String))
    },
    success: AccountBalanceResult,
    error: WorkspaceQueryError,
    idleTimeToLive: "0 millis"
  }
) {
  static readonly layerConvex: Layer.Layer<AccountBalancesQuery, never, ConvexBrowserClient> =
    this.toLayer(
      Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        return ({ teamId }) =>
          Stream.unwrap(
            Effect.gen(function*() {
              const conn = yield* convex.getClient()
              if (conn === null) {
                return Stream.succeed({ balance: null })
              }
              const cleanTeam = typeof teamId === "string" && teamId.trim().length > 0
                ? teamId.trim()
                : undefined
              return watchClientQuery<{
                readonly accountId: string
                readonly paidMsat: number
                readonly promoMicros: number
                readonly promoNearestExpiryMs: number | null
                readonly updatedMs: number
              } | null>(
                conn,
                "accounts:getBalance",
                cleanTeam !== undefined ? { teamId: cleanTeam } : {}
              ).pipe(
                  Stream.map((doc): AccountBalanceResult => ({
                    balance:
                      doc !== null
                        ? {
                          accountId: doc.accountId,
                          paidMsat: doc.paidMsat,
                          promoMicros: doc.promoMicros,
                          promoNearestExpiryMs: doc.promoNearestExpiryMs,
                          updatedAtMs: doc.updatedMs
                        }
                        : null
                  })),
                  Stream.catch(() => Stream.succeed({ balance: null }))
                )
            })
          )
      })
    )

  static readonly layerBrowser = this.toLayer(() =>
    Stream.succeed({ balance: null })
  )

  static readonly layerSsr = this.toLayer(() =>
    Stream.succeed({ balance: null })
  )
}

const emptyNetworkUsageSummary = (): NetworkUsageSummary => ({
  updatedAtMs: 0,
  activeAccounts: 0,
  todayTokens: 0,
  todayInputTokens: 0,
  todayOutputTokens: 0,
  todayCachedTokens: 0,
  todayReasoningTokens: 0,
  todayUsdMicros: 0,
  monthUsdMicros: 0,
  lifetimeTokens: 0,
  lifetimeInputTokens: 0,
  lifetimeOutputTokens: 0,
  lifetimeCachedTokens: 0,
  lifetimeReasoningTokens: 0,
  lifetimeRequests: 0,
  lifetimeUsdMicros: 0,
  hourlySeries: [],
  dailySeries: []
})

const fetchUsageSummaryRest = (
  teamId?: string | null | undefined,
  timeZone?: string | undefined
): Effect.Effect<UsageSummary, WorkspaceQueryError> => {
  const cleanTeam = typeof teamId === "string" && teamId.trim().length > 0 ? teamId.trim() : ""
  const resolvedTz = resolveActiveUsageTimeZone(timeZone)
  const params = new URLSearchParams()
  if (cleanTeam.length > 0) params.set("teamId", cleanTeam)
  if (resolvedTz.length > 0) params.set("tz", resolvedTz)
  const qs = params.size > 0 ? `?${params.toString()}` : ""
  return fetchJson(`/api/v1/usage/summary${qs}`, UsageSummary).pipe(
    Effect.catch((err) =>
      err.status === 401 || (err.status !== undefined && err.status >= 500)
        ? Effect.fail(err)
        : Effect.succeed(emptyUsageSummary("cloud"))
    )
  )
}

export class UsageSummaryQuery extends Query.StreamService<UsageSummaryQuery>()(
  "openagents/UsageSummaryQuery",
  {
    args: {
      refresh: Schema.Number,
      teamId: Schema.optional(Schema.NullOr(Schema.String)),
      timeZone: Schema.optional(Schema.String)
    },
    success: UsageSummary,
    error: WorkspaceQueryError,
    idleTimeToLive: "0 millis"
  }
) {
  static readonly layerConvex: Layer.Layer<UsageSummaryQuery, never, ConvexBrowserClient> =
    this.toLayer(
      Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        return ({ teamId, timeZone }) => {
          const cleanTeam =
            typeof teamId === "string" && teamId.trim().length > 0 ? teamId.trim() : undefined
          const resolvedTz = resolveActiveUsageTimeZone(timeZone)
          return Stream.unwrap(
            Effect.gen(function*() {
              const conn = yield* convex.getClient()
              if (conn === null) {
                return Stream.fromEffect(fetchUsageSummaryRest(cleanTeam, resolvedTz))
              }
              return watchClientQuery<
                | (Omit<
                    UsageSummary,
                    "source" | "activeRuns" | "activeSessionContextPct" | "providers" | "hourlySeries" | "dailySeries"
                  > & {
                    readonly hourlySeries: ReadonlyArray<NonNullable<UsageSummary["hourlySeries"]>[number]>
                    readonly dailySeries: ReadonlyArray<NonNullable<UsageSummary["dailySeries"]>[number]>
                  })
                | null
              >(conn, "accounts:getUsageSummary", {
                ...(cleanTeam !== undefined ? { teamId: cleanTeam } : {}),
                timeZone: resolvedTz
              }).pipe(
                Stream.filter((doc): doc is NonNullable<typeof doc> => doc !== null),
                Stream.map((doc): UsageSummary => ({
                  updatedAtMs: doc.updatedAtMs,
                  source: "cloud",
                  todayTokens: doc.todayTokens,
                  todayInputTokens: doc.todayInputTokens,
                  todayOutputTokens: doc.todayOutputTokens,
                  todayCachedTokens: doc.todayCachedTokens,
                  todayReasoningTokens: doc.todayReasoningTokens,
                  todayUsdMicros: doc.todayUsdMicros,
                  monthUsdMicros: doc.monthUsdMicros,
                  lifetimeTokens: doc.lifetimeTokens,
                  lifetimeInputTokens: doc.lifetimeInputTokens,
                  lifetimeOutputTokens: doc.lifetimeOutputTokens,
                  lifetimeCachedTokens: doc.lifetimeCachedTokens,
                  lifetimeReasoningTokens: doc.lifetimeReasoningTokens,
                  lifetimeRequests: doc.lifetimeRequests,
                  lifetimeUsdMicros: doc.lifetimeUsdMicros,
                  hourlySeries: [...doc.hourlySeries],
                  dailySeries: [...doc.dailySeries],
                  usdCreditsMicros: doc.usdCreditsMicros,
                  creditsExpiresAtMs: doc.creditsExpiresAtMs,
                  starterClaimed: doc.starterClaimed,
                  starterCapReached: doc.starterCapReached,
                  activeRuns: 0,
                  activeSessionContextPct: 0,
                  providers: []
                })),
                Stream.orElseIfEmpty(() =>
                  Stream.fromEffect(fetchUsageSummaryRest(cleanTeam, resolvedTz))
                ),
                Stream.catch(() =>
                  Stream.fromEffect(fetchUsageSummaryRest(cleanTeam, resolvedTz))
                )
              )
            })
          )
        }
      })
    )

  static readonly layerBrowser = this.toLayer(({ teamId, timeZone }) =>
    Stream.fromEffect(fetchUsageSummaryRest(teamId, timeZone))
  )

  static readonly layerSsr = this.toLayer(() =>
    Stream.succeed(emptyUsageSummary("cloud"))
  )
}

const fetchNetworkUsageRest = (
  timeZone?: string | undefined
): Effect.Effect<NetworkUsageSummary, WorkspaceQueryError> => {
  const resolvedTz = resolveActiveUsageTimeZone(timeZone)
  const qs = resolvedTz.length > 0 ? `?tz=${encodeURIComponent(resolvedTz)}` : ""
  return fetchJson(`/api/status/usage${qs}`, NetworkUsageSummary).pipe(
    Effect.catch(() => Effect.succeed(emptyNetworkUsageSummary()))
  )
}

export class NetworkUsageQuery extends Query.StreamService<NetworkUsageQuery>()(
  "openagents/NetworkUsageQuery",
  {
    args: {
      refresh: Schema.Number,
      timeZone: Schema.optional(Schema.String)
    },
    success: NetworkUsageSummary,
    error: WorkspaceQueryError,
    idleTimeToLive: "0 millis"
  }
) {
  static readonly layerConvex: Layer.Layer<NetworkUsageQuery, never, ConvexBrowserClient> =
    this.toLayer(
      Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        return ({ timeZone }) => {
          const resolvedTz = resolveActiveUsageTimeZone(timeZone)
          return Stream.unwrap(
            Effect.gen(function*() {
              const conn = yield* convex.getClient()
              if (conn === null) {
                return Stream.fromEffect(fetchNetworkUsageRest(resolvedTz))
              }
              return watchClientQuery<
                Omit<NetworkUsageSummary, "updatedAtMs" | "hourlySeries" | "dailySeries"> & {
                  readonly hourlySeries: ReadonlyArray<NonNullable<NetworkUsageSummary["hourlySeries"]>[number]>
                  readonly dailySeries: ReadonlyArray<NonNullable<NetworkUsageSummary["dailySeries"]>[number]>
                }
              >(conn, "accounts:getNetworkUsageSummary", {
                timeZone: resolvedTz
              }).pipe(
                Stream.map((doc): NetworkUsageSummary => ({
                  updatedAtMs: Date.now(),
                  activeAccounts: doc.activeAccounts,
                  todayTokens: doc.todayTokens,
                  todayInputTokens: doc.todayInputTokens,
                  todayOutputTokens: doc.todayOutputTokens,
                  todayCachedTokens: doc.todayCachedTokens,
                  todayReasoningTokens: doc.todayReasoningTokens,
                  todayUsdMicros: doc.todayUsdMicros,
                  monthUsdMicros: doc.monthUsdMicros,
                  lifetimeTokens: doc.lifetimeTokens,
                  lifetimeInputTokens: doc.lifetimeInputTokens,
                  lifetimeOutputTokens: doc.lifetimeOutputTokens,
                  lifetimeCachedTokens: doc.lifetimeCachedTokens,
                  lifetimeReasoningTokens: doc.lifetimeReasoningTokens,
                  lifetimeRequests: doc.lifetimeRequests,
                  lifetimeUsdMicros: doc.lifetimeUsdMicros,
                  hourlySeries: [...doc.hourlySeries],
                  dailySeries: [...doc.dailySeries]
                })),
                Stream.orElseIfEmpty(() => Stream.fromEffect(fetchNetworkUsageRest(resolvedTz))),
                Stream.catch(() => Stream.fromEffect(fetchNetworkUsageRest(resolvedTz)))
              )
            })
          )
        }
      })
    )

  static readonly layerBrowser = this.toLayer(({ timeZone }) =>
    Stream.fromEffect(fetchNetworkUsageRest(timeZone))
  )

  static readonly layerSsr = this.toLayer(() =>
    Stream.succeed(emptyNetworkUsageSummary())
  )
}

export class IntrospectQuery extends Query.Service<IntrospectQuery>()(
  "openagents/IntrospectQuery",
  {
    args: { refresh: Schema.Number },
    success: IntrospectListResponse,
    error: WorkspaceQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(() =>
    fetchJson("/api/v1/control/sessions", Schema.Unknown).pipe(
      Effect.map((raw) => normalizeIntrospectList(raw)),
      Effect.catch((err) =>
        err.status === 401 || (err.status !== undefined && err.status >= 500)
          ? Effect.fail(err)
          : Effect.succeed(emptyIntrospectList())
      )
    )
  )

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed(emptyIntrospectList())
  )
}

export const WorkspaceQueriesBrowser = Layer.mergeAll(
  AuthStatusQuery.layerBrowser,
  ConversationsQuery.layerBrowser,
  ConversationsStreamQuery.layerBrowser,
  DesktopHostsQuery.layerBrowser,
  EnvironmentsQuery.layerBrowser,
  HealthQuery.layerBrowser,
  WorkspaceTreeQuery.layerBrowser,
  WorkspaceFileQuery.layerBrowser,
  WorkspaceDiffQuery.layerBrowser,
  TeamsQuery.layerBrowser,
  TeamDetailsQuery.layerBrowser,
  AccountBalancesQuery.layerBrowser,
  UsageSummaryQuery.layerBrowser,
  NetworkUsageQuery.layerBrowser,
  IntrospectQuery.layerBrowser,
  DesktopQueriesWeb,
  DiagnosticsQueriesBrowser,
  ProviderAccountQueriesBrowser,
  PlatformCapabilitiesQuery.layerAuto
)

export const WorkspaceQueriesConvexBrowser = Layer.mergeAll(
  AuthStatusQuery.layerBrowser,
  ConversationsQuery.layerConvex,
  ConversationsStreamQuery.layerConvex,
  DesktopHostsQuery.layerConvex,
  EnvironmentsQuery.layerConvex,
  HealthQuery.layerBrowser,
  WorkspaceTreeQuery.layerBrowser,
  WorkspaceFileQuery.layerBrowser,
  WorkspaceDiffQuery.layerBrowser,
  TeamsQuery.layerConvex,
  TeamDetailsQuery.layerConvex,
  AccountBalancesQuery.layerConvex,
  UsageSummaryQuery.layerConvex,
  NetworkUsageQuery.layerConvex,
  IntrospectQuery.layerBrowser,
  DesktopQueriesWeb,
  DiagnosticsQueriesBrowser,
  PublicProjectQueriesBrowser,
  ProviderAccountQueriesConvexBrowser,
  RuntimeQueriesBrowser,
  BrowserSessionQueriesBrowser,
  PlatformCapabilitiesQuery.layerAuto
)

export const WorkspaceQueriesSsr = Layer.mergeAll(
  AuthStatusQuery.layerSsr,
  ConversationsQuery.layerSsr,
  ConversationsStreamQuery.layerSsr,
  DesktopHostsQuery.layerSsr,
  EnvironmentsQuery.layerSsr,
  HealthQuery.layerSsr,
  WorkspaceTreeQuery.layerSsr,
  WorkspaceFileQuery.layerSsr,
  WorkspaceDiffQuery.layerSsr,
  TeamsQuery.layerSsr,
  TeamDetailsQuery.layerSsr,
  AccountBalancesQuery.layerSsr,
  UsageSummaryQuery.layerSsr,
  NetworkUsageQuery.layerSsr,
  IntrospectQuery.layerSsr,
  DesktopQueriesWeb,
  DiagnosticsQueriesSsr,
  PublicProjectQueriesSsr,
  ProviderAccountQueriesSsr,
  RuntimeQueriesSsr,
  BrowserSessionQueriesSsr,
  PlatformCapabilitiesQuery.layerAuto
)
