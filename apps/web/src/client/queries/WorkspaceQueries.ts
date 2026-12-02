import { Query } from "effect/ui"
import { Cause, Deferred, Effect, Exit, Layer, Option, Schema, Scope, Stream } from "effect"
import refs from "../../../confect/_generated/refs.ts"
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
  DEFAULT_ENV_ID,
  DEFAULT_PREBAKED_REPOS,
  EMPTY_ENV_ID,
  ensureBuiltInEnvironments,
  SandboxEnvironment
} from "@openagentsinc/shared/environments.ts"
import {
  normalizeProjectMcpConnectorSummary,
  ProjectMcpAuthChallenge,
  ProjectMcpConnectorSummary,
  ProjectMcpToolSummary
} from "@openagentsinc/shared/project-connectors.ts"
import {
  type EffortLevel,
  type LibraryItemKind,
  type ProjectActivityEntry,
  type ProjectConnector,
  type ProjectDefaultExecutionTarget,
  type ProjectHarnessSetting,
  type ProjectLibraryComment,
  type ProjectLibraryItem,
  type ProjectPullRequest,
  ProjectRecord,
  type ProjectRoutine,
  ProjectsListResponse,
  type ProjectThreadSummary,
  ProjectWorkspaceBundle,
  type PullRequestStatus,
  TeamDetails,
  TeamsListResponse,
  type ThreadExecutionTarget,
  type ThreadTriageState
} from "@openagentsinc/shared/teams-projects.ts"
import {
  emptyIntrospectList,
  IntrospectListResponse,
  normalizeIntrospectList
} from "@openagentsinc/shared/introspect.ts"
import {
  emptyUsageSummary,
  UsageSummary
} from "@openagentsinc/shared/usage.ts"
import {
  EMPTY_PROJECT_WORKFLOWS_SNAPSHOT,
  ProjectWorkflowsSnapshot
} from "@openagentsinc/shared/workflows.ts"
import {
  WorkspaceDiffResponse,
  WorkspaceDiffSourceSchema,
  WorkspaceFileResponse,
  WorkspaceTreeResponse,
  type WorkspaceDiffSource
} from "@openagentsinc/shared/workspace.ts"
import { ConvexBrowserClient, type ConvexConnection } from "../services/ConvexClientLayer.ts"
import { LocalCache } from "../services/LocalCache.ts"
import { PlatformCapabilitiesQuery } from "../services/PlatformCapabilities.ts"
import { DesktopQueriesWeb } from "./DesktopQueries.ts"
import {
  DiagnosticsQueriesBrowser,
  DiagnosticsQueriesSsr
} from "./DiagnosticsQueries.ts"
import {
  MobilePushQueriesBrowser,
  MobilePushQueriesConvexBrowser,
  MobilePushQueriesSsr
} from "./MobilePushQueries.ts"
import { PublicProjectQueriesSsr } from "./PublicProjectQueries.ts"
import {
  ProviderAccountQueriesBrowser,
  ProviderAccountQueriesConvexBrowser,
  ProviderAccountQueriesSsr
} from "./ProviderAccountQueries.ts"
import {
  BriefingsQueriesBrowser,
  BriefingsQueriesSsr
} from "./BriefingQueries.ts"
import {
  BrowserSessionQueriesBrowser,
  BrowserSessionQueriesSsr
} from "./BrowserSessionQueries.ts"
import {
  ConsumerAppsQueriesBrowser,
  ConsumerAppsQueriesSsr
} from "./ConsumerAppQueries.ts"
import {
  SovereignIdentityQueriesBrowser,
  SovereignIdentityQueriesSsr
} from "./SovereignIdentityQueries.ts"
import {
  RuntimeQueriesBrowser,
  RuntimeQueriesSsr
} from "./RuntimeQueries.ts"
import {
  SourceControlQueriesBrowser,
  SourceControlQueriesSsr
} from "./SourceControlQueries.ts"

export const WorkspaceQueryError = Schema.TaggedStruct("WorkspaceQueryError", {
  message: Schema.String,
  status: Schema.optional(Schema.Number),
  code: Schema.optional(Schema.String)
})
export type WorkspaceQueryError = typeof WorkspaceQueryError.Type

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
      message: "Sign in to your OpenAgents account to sync cloud workspaces."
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

const queryError = (
  message: string,
  status?: number | undefined,
  code?: string | undefined
): WorkspaceQueryError => ({
  _tag: "WorkspaceQueryError",
  message,
  ...(status !== undefined ? { status } : {}),
  ...(code !== undefined && code.length > 0 ? { code } : {})
})

const isBuiltInEnvId = (id: string): boolean => id === DEFAULT_ENV_ID || id === EMPTY_ENV_ID

class HttpFetchError extends Error {
  readonly status: number
  readonly code: string | undefined
  constructor(message: string, status: number, code?: string | undefined) {
    super(message)
    this.status = status
    this.code = code
  }
}

const fetchJson = <T>(url: string): Effect.Effect<T, WorkspaceQueryError> =>
  Effect.tryPromise({
    try: async () => {
      const res = await fetch(url, { headers: { accept: "application/json" } })
      if (!res.ok) {
        const text = await res.text().catch(() => "")
        let message = text.slice(0, 200) || `HTTP ${res.status}`
        let code: string | undefined = undefined
        if (text.trim().length > 0) {
          try {
            const parsed = JSON.parse(text) as { error?: unknown; message?: unknown; code?: unknown }
            if (typeof parsed.error === "string" && parsed.error.trim().length > 0) {
              message = parsed.error.trim()
            } else if (typeof parsed.message === "string" && parsed.message.trim().length > 0) {
              message = parsed.message.trim()
            }
            if (typeof parsed.code === "string" && parsed.code.trim().length > 0) {
              code = parsed.code.trim()
            }
          } catch {
            // keep plain text fallback
          }
        }
        throw new HttpFetchError(message, res.status, code)
      }
      return (await res.json()) as T
    },
    catch: (err) =>
      err instanceof HttpFetchError
        ? queryError(err.message, err.status, err.code)
        : queryError(err instanceof Error ? err.message : String(err))
  })

/**
 * Shared reactive subscription holder for `Query.Service` consumers:
 * keeps a single live `@confect/js` `WebSocketClient.reactiveQuery` stream alive inside
 * the Layer's `Scope`, updates `LocalCache` on every push, and serves instant cold-start
 * or hot-in-memory values with automatic REST fallback when Convex is unavailable.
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
              "Sign in to your OpenAgents account to sync cloud workspaces.",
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

      const first = yield* Deferred.await(deferred)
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
    fetchJson<Record<string, unknown>>("/api/auth/me").pipe(
      Effect.map((raw) => {
        const principal = (raw["principal"] ?? {}) as Record<string, unknown>
        const github = (raw["github"] ?? {}) as Record<string, unknown>
        const rawScopes = Array.isArray(github["scopes"])
          ? github["scopes"].filter((x): x is string => typeof x === "string")
          : []
        const email = typeof principal["email"] === "string" ? principal["email"] : null
        const accountId =
          typeof principal["accountId"] === "string" && principal["accountId"].trim().length > 0
            ? principal["accountId"].trim()
            : null
        return {
          checked: true,
          authenticated: raw["authenticated"] === true,
          signedIn: raw["signedIn"] === true,
          isAdmin: raw["isAdmin"] === true || isAdminEmail(email),
          authRequired: raw["mode"] === "required",
          workosEnabled: raw["workosEnabled"] === true,
          accountId,
          label: typeof principal["label"] === "string" ? principal["label"] : "",
          email,
          githubConnected: github["connected"] === true,
          githubNeedsReauth: github["needsReauth"] === true,
          githubLogin: typeof github["login"] === "string" ? github["login"] : null,
          githubScopes: rawScopes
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
  fetchJson<{
    environments?: ReadonlyArray<SandboxEnvironment>
    cachedRepos?: ReadonlyArray<string>
  }>("/api/environments").pipe(
    Effect.map((data) => ({
      environments: [...ensureBuiltInEnvironments(data.environments ?? [])],
      cachedRepos: [...(data.cachedRepos ?? [])]
    }))
  )

export const mapConvexEnvironments = (
  docs: ReadonlyArray<{
    readonly envId: string
    readonly teamId?: string | undefined
    readonly name: string
    readonly description: string
    readonly image: string
    readonly repos: ReadonlyArray<{
      readonly slug: string
      readonly ref?: string | undefined
      readonly dir?: string | undefined
    }>
    readonly setupCommand: string
    readonly isDefault: boolean
    readonly updatedMs: number
  }>
): EnvironmentsListResult => {
  const mapped: Array<SandboxEnvironment> = docs.map((doc) => ({
    id: doc.envId,
    ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
    name: doc.name,
    description: doc.description,
    image: doc.image,
    repos: doc.repos.map((r) => ({
      slug: r.slug,
      ...(r.ref !== undefined ? { ref: r.ref } : {}),
      ...(r.dir !== undefined ? { dir: r.dir } : {})
    })),
    setupCommand: doc.setupCommand,
    isDefault: doc.isDefault,
    builtIn: isBuiltInEnvId(doc.envId),
    updatedAtMs: doc.updatedMs
  }))
  return {
    environments: [...ensureBuiltInEnvironments(mapped)],
    cachedRepos: DEFAULT_PREBAKED_REPOS.map((r) => r.slug)
  }
}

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
          conn.client
            .reactiveQuery(refs.public.environments.list)
            .pipe(Stream.map(mapConvexEnvironments)),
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
  return fetchJson<{ conversations?: ReadonlyArray<ConversationSummary> }>(url).pipe(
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

export const mapConvexConversations = (
  docs: ReadonlyArray<{
    readonly externalId: string
    readonly accountId: string
    readonly revision: number
    readonly title: string
    readonly sourceDevice: string
    readonly workspace: string
    readonly teamId?: string | undefined
    readonly projectId?: string | undefined
    readonly isShared?: boolean | undefined
    readonly branchName?: string | undefined
    readonly pinned: boolean
    readonly archived: boolean
    readonly archivedAtMs?: number | undefined
    readonly settledAtMs?: number | undefined
    readonly snoozedUntilMs?: number | undefined
    readonly autoSettleOptOut?: boolean | undefined
    readonly forkedFromConversationId?: string | undefined
    readonly forkedAtTurnId?: string | undefined
    readonly lastReadAtMs?: number | undefined
    readonly unread?: boolean | undefined
    readonly parentSessionId?: string | undefined
    readonly isSideChat?: boolean | undefined
    readonly lastEventSeq: number
    readonly activeTurnId?: string | undefined
    readonly createdMs: number
    readonly updatedMs: number
  }>
): ConversationsListResult => ({
  conversations: docs
    .map((doc) => ({
      id: doc.externalId,
      account: doc.accountId,
      revision: doc.revision,
      title: doc.title,
      sourceDevice: doc.sourceDevice,
      workspace: doc.workspace,
      ...(doc.teamId !== undefined ? { teamId: doc.teamId } : {}),
      ...(doc.projectId !== undefined ? { projectId: doc.projectId } : {}),
      ...(doc.isShared !== undefined ? { isShared: doc.isShared } : {}),
      ...(doc.branchName !== undefined && doc.branchName.length > 0
        ? { branchName: doc.branchName }
        : {}),
      pinned: doc.pinned,
      archived: doc.archived,
      ...(doc.archivedAtMs !== undefined ? { archivedAtMs: doc.archivedAtMs } : {}),
      ...(doc.settledAtMs !== undefined ? { settledAtMs: doc.settledAtMs } : {}),
      ...(doc.snoozedUntilMs !== undefined ? { snoozedUntilMs: doc.snoozedUntilMs } : {}),
      ...(doc.autoSettleOptOut !== undefined ? { autoSettleOptOut: doc.autoSettleOptOut } : {}),
      ...(doc.forkedFromConversationId !== undefined
        ? { forkedFromConversationId: doc.forkedFromConversationId }
        : {}),
      ...(doc.forkedAtTurnId !== undefined ? { forkedAtTurnId: doc.forkedAtTurnId } : {}),
      ...(doc.lastReadAtMs !== undefined ? { lastReadAtMs: doc.lastReadAtMs } : {}),
      ...(doc.unread !== undefined ? { unread: doc.unread } : {}),
      ...(doc.parentSessionId !== undefined ? { parentSessionId: doc.parentSessionId } : {}),
      ...(doc.isSideChat !== undefined ? { isSideChat: doc.isSideChat } : {}),
      lastEventId: doc.lastEventSeq,
      ...(doc.activeTurnId !== undefined && doc.activeTurnId.length > 0
        ? { activeTurnId: doc.activeTurnId }
        : {}),
      createdAtMs: doc.createdMs,
      updatedAtMs: doc.updatedMs
    }))
    .filter((conv) => isNonEmptyConversation(conv)),
  confirmed: true
})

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
          conn.client
            .reactiveQuery(refs.public.conversations.list, { archived: false })
            .pipe(Stream.map(mapConvexConversations)),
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
          return yield* conn.client
            .query(refs.public.conversations.list, {
              archived: false,
              ...(cleanTeam.length > 0 ? { teamId: cleanTeam } : {}),
              ...(cleanProject.length > 0 ? { projectId: cleanProject } : {})
            })
            .pipe(
              Effect.map(mapConvexConversations),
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
                return conn.client
                  .reactiveQuery(refs.public.conversations.list, {
                    ...(archived !== undefined ? { archived } : { archived: false }),
                    ...(cleanTeam.length > 0 ? { teamId: cleanTeam } : {}),
                    ...(cleanProject.length > 0 ? { projectId: cleanProject } : {})
                  })
                  .pipe(
                    Stream.map(mapConvexConversations),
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
    fetchJson<Record<string, unknown>>("/api/health").pipe(
      Effect.map((raw) => {
        const worker = (raw["worker"] ?? {}) as Record<string, unknown>
        const rawCached = Array.isArray(raw["cachedRepos"])
          ? raw["cachedRepos"].filter((x): x is string => typeof x === "string")
          : []
        return {
          ok: raw["ok"] === true,
          controlPlaneOk: raw["controlPlaneOk"] !== false,
          storageMode: typeof raw["storageMode"] === "string" ? raw["storageMode"] : "memory",
          backendMode: typeof raw["backendMode"] === "string" ? raw["backendMode"] : "unattached",
          workerLabel: typeof worker["label"] === "string" ? worker["label"] : "Control plane ready",
          activeSessions: typeof raw["activeSessions"] === "number" ? raw["activeSessions"] : 0,
          cachedRepos: rawCached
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

export const fetchWorkspaceTreeRest = ({
  sessionId,
  dir
}: {
  readonly sessionId: string
  readonly dir: string
}): Effect.Effect<WorkspaceTreeResponse, WorkspaceQueryError> => {
  const trimmedSession = sessionId.trim()
  const suffix =
    trimmedSession.length > 0 ? `&sessionId=${encodeURIComponent(trimmedSession)}` : ""
  return fetchJson<WorkspaceTreeResponse>(
    `/api/workspace/tree?dir=${encodeURIComponent(dir)}${suffix}`
  )
}

export class WorkspaceTreeQuery extends Query.Service<WorkspaceTreeQuery>()(
  "openagents/WorkspaceTreeQuery",
  {
    args: { sessionId: Schema.String, dir: Schema.String, refresh: Schema.Number },
    success: WorkspaceTreeResponse,
    error: WorkspaceQueryError,
    staleTime: "5 seconds"
  }
) {
  static readonly layerBrowser = this.toLayer(({ sessionId, dir }) =>
    fetchWorkspaceTreeRest({ sessionId, dir })
  )
  static readonly layerSsr = this.toLayer(({ dir }) =>
    Effect.succeed({ cwd: "", dir, entries: [] })
  )
}

export const fetchWorkspaceFileRest = ({
  sessionId,
  path
}: {
  readonly sessionId: string
  readonly path: string
}): Effect.Effect<WorkspaceFileResponse, WorkspaceQueryError> => {
  const trimmedSession = sessionId.trim()
  const suffix =
    trimmedSession.length > 0 ? `&sessionId=${encodeURIComponent(trimmedSession)}` : ""
  return fetchJson<WorkspaceFileResponse>(
    `/api/workspace/file?path=${encodeURIComponent(path)}${suffix}`
  )
}

export class WorkspaceFileQuery extends Query.Service<WorkspaceFileQuery>()(
  "openagents/WorkspaceFileQuery",
  {
    args: { sessionId: Schema.String, path: Schema.String, refresh: Schema.Number },
    success: WorkspaceFileResponse,
    error: WorkspaceQueryError,
    staleTime: "5 seconds"
  }
) {
  static readonly layerBrowser = this.toLayer(({ sessionId, path }) =>
    fetchWorkspaceFileRest({ sessionId, path })
  )
  static readonly layerSsr = this.toLayer(({ path }) =>
    Effect.succeed({ path, content: "", truncated: false, bytes: 0, language: "text" })
  )
}

export const fetchWorkspaceDiffRest = ({
  sessionId,
  source,
  baseRef,
  commitSha,
  fromRef,
  toRef,
  turnId,
  ignoreWhitespace,
  repoDir
}: {
  readonly sessionId: string
  readonly source?: WorkspaceDiffSource | undefined
  readonly baseRef?: string | undefined
  readonly commitSha?: string | undefined
  readonly fromRef?: string | undefined
  readonly toRef?: string | undefined
  readonly turnId?: string | undefined
  readonly ignoreWhitespace?: boolean | undefined
  readonly repoDir?: string | undefined
}): Effect.Effect<WorkspaceDiffResponse, WorkspaceQueryError> => {
  const params = new URLSearchParams()
  const trimmedSession = sessionId.trim()
  if (trimmedSession.length > 0) params.set("sessionId", trimmedSession)
  if (source && source !== "uncommitted") params.set("source", source)
  if (baseRef && baseRef.trim().length > 0) params.set("baseRef", baseRef.trim())
  if (commitSha && commitSha.trim().length > 0) params.set("commitSha", commitSha.trim())
  if (fromRef && fromRef.trim().length > 0) params.set("fromRef", fromRef.trim())
  if (toRef && toRef.trim().length > 0) params.set("toRef", toRef.trim())
  if (turnId && turnId.trim().length > 0) params.set("turnId", turnId.trim())
  if (ignoreWhitespace) params.set("ignoreWhitespace", "1")
  if (repoDir && repoDir.trim().length > 0) params.set("repoDir", repoDir.trim())
  const q = params.toString()
  return fetchJson<WorkspaceDiffResponse>(`/api/workspace/diff${q.length > 0 ? `?${q}` : ""}`)
}

export class WorkspaceDiffQuery extends Query.Service<WorkspaceDiffQuery>()(
  "openagents/WorkspaceDiffQuery",
  {
    args: {
      sessionId: Schema.String,
      refresh: Schema.Number,
      source: Schema.optional(WorkspaceDiffSourceSchema),
      baseRef: Schema.optional(Schema.String),
      commitSha: Schema.optional(Schema.String),
      fromRef: Schema.optional(Schema.String),
      toRef: Schema.optional(Schema.String),
      turnId: Schema.optional(Schema.String),
      ignoreWhitespace: Schema.optional(Schema.Boolean),
      repoDir: Schema.optional(Schema.String)
    },
    success: WorkspaceDiffResponse,
    error: WorkspaceQueryError,
    staleTime: "5 seconds"
  }
) {
  static readonly layerBrowser = this.toLayer((args) => fetchWorkspaceDiffRest(args))
  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed({
      cwd: "",
      isGitRepo: false,
      branch: "",
      clean: true,
      files: [],
      rawDiff: ""
    })
  )
}

const fetchDesktopHostsRest = (): Effect.Effect<DesktopHostsResponse, WorkspaceQueryError> =>
  fetchJson<DesktopHostsResponse>("/api/desktop/hosts")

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
    }
    readonly online: boolean
    readonly activeGrants: ReadonlyArray<{
      readonly grantId: string
      readonly accountId: string
      readonly hostId: string
      readonly rights: ReadonlyArray<"observe" | "operate" | "terminal">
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
            conn.client.reactiveQuery(refs.public.desktop.listHosts).pipe(
              Stream.mapEffect((summaries) =>
                conn.client.query(refs.public.desktop.listAudit, { limit: 50 }).pipe(
                  Effect.orElseSucceed(() => []),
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
  fetchJson<TeamsListResponse>("/api/teams").pipe(
    Effect.map((data) => ({
      teams: [...(data.teams ?? [])],
      pendingInvitations: [...(data.pendingInvitations ?? [])]
    }))
  )

const fetchTeamDetailsRest = (
  teamId: string
): Effect.Effect<TeamDetails | null, WorkspaceQueryError> =>
  fetchJson<TeamDetails>(`/api/teams/${encodeURIComponent(teamId)}`).pipe(
    Effect.catch((err) => (err.status === 404 ? Effect.succeed(null) : Effect.fail(err)))
  )

const fetchProjectsRest = (opts?: {
  readonly teamId?: string | null | undefined
  readonly includeArchived?: boolean | undefined
}): Effect.Effect<ProjectsListResponse, WorkspaceQueryError> => {
  const qs = new URLSearchParams()
  if (opts?.teamId && opts.teamId.trim().length > 0) qs.set("teamId", opts.teamId.trim())
  if (opts?.includeArchived) qs.set("includeArchived", "true")
  const suffix = qs.toString()
  const url = suffix.length > 0 ? `/api/projects?${suffix}` : "/api/projects"
  return fetchJson<{ projects?: ReadonlyArray<ProjectRecord> }>(url).pipe(
    Effect.map((data) => ({ projects: [...(data.projects ?? [])] }))
  )
}

interface ConvexProjectDoc {
  readonly projectId: string
  readonly accountId?: string | undefined
  readonly teamId?: string | undefined
  readonly name: string
  readonly slug?: string | undefined
  readonly icon?: string | undefined
  readonly description?: string | undefined
  readonly goal?: string | undefined
  readonly githubRepo: string
  readonly repos?: ReadonlyArray<{
    readonly slug: string
    readonly ref?: string | undefined
    readonly dir?: string | undefined
  }> | undefined
  readonly instructions: string
  readonly coordinatorConversationId?: string | undefined
  readonly defaultEnvironmentId?: string | undefined
  readonly defaultModel?: string | undefined
  readonly coordinatorProviderAccountId?: string | undefined
  readonly coordinatorModel?: string | undefined
  readonly coordinatorEffort?: EffortLevel | undefined
  readonly coordinatorHarness?: ProjectHarnessSetting | undefined
  readonly threadProviderAccountId?: string | undefined
  readonly threadModel?: string | undefined
  readonly threadEffort?: EffortLevel | undefined
  readonly threadHarness?: ProjectHarnessSetting | undefined
  readonly defaultExecutionTarget?: ProjectDefaultExecutionTarget | undefined
  readonly maxConcurrentThreads?: number | undefined
  readonly allowedPathGlobs?: ReadonlyArray<string> | undefined
  readonly forbiddenPathGlobs?: ReadonlyArray<string> | undefined
  readonly maxFixIterationsPerPr?: number | undefined
  readonly maxThreadWallClockMs?: number | undefined
  readonly maxThreadCostUsd?: number | undefined
  readonly dailyBudgetUsd?: number | undefined
  readonly planBeforeStart?: boolean | undefined
  readonly autoContinueOnLimitReset?: boolean | undefined
  readonly paused?: boolean | undefined
  readonly memoryDoc?: string | undefined
  readonly memoryUpdatedMs?: number | undefined
  readonly defaultTools?: ReadonlyArray<string> | undefined
  readonly visibility?: "private" | "team" | "public" | undefined
  readonly pinned?: boolean | undefined
  readonly archived?: boolean | undefined
  readonly createdByAccountId?: string | undefined
  readonly createdMs: number
  readonly updatedMs: number
}

const mapOneConvexProject = (doc: ConvexProjectDoc): ProjectRecord => ({
  id: doc.projectId,
  accountId: doc.accountId ?? "",
  teamId: doc.teamId ?? null,
  name: doc.name,
  slug:
    doc.slug ??
    (doc.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "") || "project"),
  ...(doc.icon !== undefined ? { icon: doc.icon } : {}),
  description: doc.description ?? "",
  ...(doc.goal !== undefined ? { goal: doc.goal } : {}),
  githubRepo: doc.githubRepo,
  repos: doc.repos
    ? doc.repos.map((r) => ({
      slug: r.slug,
      ...(r.ref !== undefined ? { ref: r.ref } : {}),
      ...(r.dir !== undefined ? { dir: r.dir } : {})
    }))
    : doc.githubRepo.length > 0
      ? [{ slug: doc.githubRepo }]
      : [],
  instructions: doc.instructions,
  coordinatorConversationId: doc.coordinatorConversationId ?? null,
  defaultEnvironmentId: doc.defaultEnvironmentId ?? null,
  defaultModel: doc.defaultModel ?? null,
  coordinatorProviderAccountId: doc.coordinatorProviderAccountId ?? null,
  coordinatorModel: doc.coordinatorModel ?? null,
  coordinatorEffort: doc.coordinatorEffort ?? "low",
  coordinatorHarness: doc.coordinatorHarness ?? "auto",
  threadProviderAccountId: doc.threadProviderAccountId ?? null,
  threadModel: doc.threadModel ?? null,
  threadEffort: doc.threadEffort ?? "medium",
  threadHarness: doc.threadHarness ?? "auto",
  defaultExecutionTarget: doc.defaultExecutionTarget ?? "auto",
  maxConcurrentThreads: doc.maxConcurrentThreads ?? 5,
  ...(doc.allowedPathGlobs !== undefined ? { allowedPathGlobs: [...doc.allowedPathGlobs] } : {}),
  ...(doc.forbiddenPathGlobs !== undefined ? { forbiddenPathGlobs: [...doc.forbiddenPathGlobs] } : {}),
  ...(doc.maxFixIterationsPerPr !== undefined ? { maxFixIterationsPerPr: doc.maxFixIterationsPerPr } : {}),
  ...(doc.maxThreadWallClockMs !== undefined ? { maxThreadWallClockMs: doc.maxThreadWallClockMs } : {}),
  ...(doc.maxThreadCostUsd !== undefined ? { maxThreadCostUsd: doc.maxThreadCostUsd } : {}),
  ...(doc.dailyBudgetUsd !== undefined ? { dailyBudgetUsd: doc.dailyBudgetUsd } : {}),
  planBeforeStart: doc.planBeforeStart ?? false,
  autoContinueOnLimitReset: doc.autoContinueOnLimitReset ?? true,
  paused: doc.paused ?? false,
  memoryDoc: doc.memoryDoc ?? "",
  memoryUpdatedAtMs: doc.memoryUpdatedMs ?? null,
  defaultTools: doc.defaultTools ? [...doc.defaultTools] : [],
  visibility: doc.visibility ?? (doc.teamId ? "team" : "private"),
  pinned: doc.pinned ?? false,
  archived: doc.archived ?? false,
  createdByAccountId: doc.createdByAccountId ?? doc.accountId ?? "",
  createdAtMs: doc.createdMs,
  updatedAtMs: doc.updatedMs
})

const mapConvexProjects = (docs: ReadonlyArray<ConvexProjectDoc>): ProjectsListResponse => ({
  projects: docs.map(mapOneConvexProject)
})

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
            conn.client.reactiveQuery(refs.public.teams.list).pipe(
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
    Effect.succeed({ teams: [], pendingInvitations: [] })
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
                    "Sign in to your OpenAgents account to sync cloud workspaces.",
                    401,
                    "unauthenticated"
                  )
                )
              }
              return yield* fetchTeamDetailsRest(clean)
            }
            return yield* conn.client
              .query(refs.public.teams.get, { teamId: clean })
              .pipe(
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

export class ProjectsQuery extends Query.StreamService<ProjectsQuery>()(
  "openagents/ProjectsQuery",
  {
    args: {
      refresh: Schema.Number,
      teamId: Schema.optional(Schema.NullOr(Schema.String)),
      includeArchived: Schema.optional(Schema.Boolean)
    },
    success: ProjectsListResponse,
    error: WorkspaceQueryError,
    idleTimeToLive: "0 millis"
  }
) {
  static readonly makeLayerConvex = (opts?: {
    readonly isSignedOut?: (() => Effect.Effect<boolean>) | undefined
  }): Layer.Layer<ProjectsQuery, never, ConvexBrowserClient> =>
    this.toLayer(
      Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        return ({ teamId, includeArchived }) =>
          Stream.unwrap(
            Effect.gen(function*() {
              const cleanTeam = teamId?.trim() || undefined
              const conn = yield* convex.getClient()
              if (conn === null) {
                if (opts?.isSignedOut !== undefined && (yield* opts.isSignedOut())) {
                  return Stream.fail(
                    queryError(
                      "Sign in to your OpenAgents account to sync cloud workspaces.",
                      401,
                      "unauthenticated"
                    )
                  )
                }
                return Stream.fromEffect(
                  fetchProjectsRest({ teamId: cleanTeam ?? null, includeArchived })
                )
              }
              return conn.client
                .reactiveQuery(refs.public.projects.list, {
                  ...(cleanTeam !== undefined ? { teamId: cleanTeam } : {}),
                  ...(includeArchived !== undefined ? { includeArchived } : {})
                })
                .pipe(
                  Stream.map(mapConvexProjects),
                  Stream.catch(() =>
                    Stream.fromEffect(
                      fetchProjectsRest({ teamId: cleanTeam ?? null, includeArchived })
                    )
                  )
                )
            })
          )
      })
    )

  static readonly layerConvex: Layer.Layer<ProjectsQuery, never, ConvexBrowserClient> =
    ProjectsQuery.makeLayerConvex()

  static readonly layerBrowser = this.toLayer(({ teamId, includeArchived }) =>
    Stream.fromEffect(fetchProjectsRest({ teamId, includeArchived }))
  )

  static readonly layerSsr = this.toLayer(() =>
    Stream.succeed({ projects: [] })
  )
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
    args: { refresh: Schema.Number },
    success: AccountBalanceResult,
    error: WorkspaceQueryError,
    idleTimeToLive: "0 millis"
  }
) {
  static readonly layerConvex: Layer.Layer<AccountBalancesQuery, never, ConvexBrowserClient> =
    this.toLayer(
      Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        return () =>
          Stream.unwrap(
            Effect.gen(function*() {
              const conn = yield* convex.getClient()
              if (conn === null) {
                return Stream.succeed({ balance: null })
              }
              return conn.client.reactiveQuery(refs.public.accounts.getBalance).pipe(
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

export class UsageSummaryQuery extends Query.Service<UsageSummaryQuery>()(
  "openagents/UsageSummaryQuery",
  {
    args: { refresh: Schema.Number },
    success: UsageSummary,
    error: WorkspaceQueryError,
    staleTime: "0 millis"
  }
) {
  static readonly layerBrowser = this.toLayer(() =>
    fetchJson<UsageSummary>("/api/v1/usage/summary").pipe(
      Effect.catch(() => Effect.succeed(emptyUsageSummary("cloud")))
    )
  )

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed(emptyUsageSummary("cloud"))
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
    fetchJson<unknown>("/api/v1/control/sessions").pipe(
      Effect.map((raw) => normalizeIntrospectList(raw)),
      Effect.catch(() => Effect.succeed(emptyIntrospectList()))
    )
  )

  static readonly layerSsr = this.toLayer(() =>
    Effect.succeed(emptyIntrospectList())
  )
}

export const ProjectWorkspaceResult = Schema.Struct({
  workspace: Schema.NullOr(ProjectWorkspaceBundle)
})
export type ProjectWorkspaceResult = typeof ProjectWorkspaceResult.Type

const fetchProjectWorkspaceRest = (
  projectId: string
): Effect.Effect<ProjectWorkspaceResult, WorkspaceQueryError> =>
  fetchJson<{ workspace?: ProjectWorkspaceBundle | null }>(
    `/api/projects/${encodeURIComponent(projectId)}/workspace`
  ).pipe(
    Effect.map((data) => ({ workspace: data.workspace ?? null })),
    Effect.catch((err) =>
      err.status === 404 ? Effect.succeed({ workspace: null }) : Effect.fail(err)
    )
  )

const mapConvexWorkspace = (raw: {
  readonly project: ConvexProjectDoc
  readonly coordinatorConversationId: string
  readonly threads: ReadonlyArray<{
    readonly externalId: string
    readonly projectId?: string | undefined
    readonly teamId?: string | undefined
    readonly threadRole?: "standalone" | "project_coordinator" | "project_thread" | undefined
    readonly lastEventSeq?: number | undefined
    readonly title: string
    readonly branchName?: string | undefined
    readonly executionTarget?: ThreadExecutionTarget | undefined
    readonly desktopHostId?: string | undefined
    readonly triageState?: ThreadTriageState | undefined
    readonly triageSummary?: string | undefined
    readonly blockedQuestion?: string | undefined
    readonly progressDone?: number | undefined
    readonly progressTotal?: number | undefined
    readonly threadModel?: string | undefined
    readonly threadEffort?: EffortLevel | undefined
    readonly providerAccountId?: string | undefined
    readonly harness?: ProjectThreadSummary["harness"] | undefined
    readonly providerCapabilities?: ProjectThreadSummary["providerCapabilities"] | undefined
    readonly unread?: boolean | undefined
    readonly createdMs: number
    readonly updatedMs: number
  }>
  readonly pullRequests: ReadonlyArray<{
    readonly prId: string
    readonly projectId: string
    readonly conversationId: string
    readonly repoSlug: string
    readonly prNumber: number
    readonly title: string
    readonly url: string
    readonly branchName: string
    readonly status: PullRequestStatus
    readonly additions: number
    readonly deletions: number
    readonly ciPassed: number
    readonly ciInProgress: number
    readonly ciFailed: number
    readonly autoFixCi: boolean
    readonly autoMerge: boolean
    readonly createdMs: number
    readonly updatedMs: number
  }>
  readonly libraryItems: ReadonlyArray<{
    readonly itemId: string
    readonly projectId: string
    readonly kind: LibraryItemKind
    readonly folder: string
    readonly title: string
    readonly mimeType: string
    readonly content: string
    readonly summary: string
    readonly sourceConversationId?: string | undefined
    readonly storageId?: string | undefined
    readonly byteLength?: number | undefined
    readonly fileName?: string | undefined
    readonly pinned: boolean
    readonly comments: ReadonlyArray<ProjectLibraryComment>
    readonly createdByAccountId: string
    readonly createdMs: number
    readonly updatedMs: number
  }>
  readonly routines: ReadonlyArray<{
    readonly routineId: string
    readonly projectId: string
    readonly name: string
    readonly scheduleLabel: string
    readonly cronExpression: string
    readonly timezone: string
    readonly prompt: string
    readonly enabled: boolean
    readonly lastRunMs?: number | undefined
    readonly nextRunMs?: number | undefined
    readonly lastStatus: string
    readonly lastSpawnedConversationId?: string | undefined
    readonly misfireWindowMs?: number | undefined
    readonly overlapPolicy?: ProjectRoutine["overlapPolicy"]
    readonly maxRetries?: number | undefined
    readonly createdMs: number
    readonly updatedMs: number
  }>
  readonly connectors: ReadonlyArray<{
    readonly connectorId: string
    readonly projectId: string
    readonly connectorSlug: string
    readonly name: string
    readonly category: string
    readonly description: string
    readonly enabled: boolean
    readonly configJson: string
    readonly connectedMs: number
    readonly updatedMs: number
  }>
  readonly activity: ReadonlyArray<{
    readonly projectId: string
    readonly teamId?: string | undefined
    readonly actorAccountId: string
    readonly action: ProjectActivityEntry["action"]
    readonly summary: string
    readonly createdMs: number
  }>
  readonly totalTurns: number
}): ProjectWorkspaceBundle => {
  const project = mapOneConvexProject(raw.project)
  const pullRequests: Array<ProjectPullRequest> = (raw.pullRequests ?? []).map((p) => ({
    id: p.prId,
    projectId: p.projectId,
    conversationId: p.conversationId,
    repoSlug: p.repoSlug,
    prNumber: p.prNumber,
    title: p.title,
    url: p.url,
    branchName: p.branchName,
    status: p.status,
    additions: p.additions,
    deletions: p.deletions,
    ciPassed: p.ciPassed,
    ciInProgress: p.ciInProgress,
    ciFailed: p.ciFailed,
    autoFixCi: p.autoFixCi,
    autoMerge: p.autoMerge,
    createdAtMs: p.createdMs,
    updatedAtMs: p.updatedMs
  }))
  const libraryItems: Array<ProjectLibraryItem> = (raw.libraryItems ?? []).map((i) => ({
    id: i.itemId,
    projectId: i.projectId,
    kind: i.kind,
    folder: i.folder,
    title: i.title,
    mimeType: i.mimeType,
    content: i.content,
    summary: i.summary,
    sourceConversationId: i.sourceConversationId ?? null,
    ...(i.storageId !== undefined ? { storageId: i.storageId } : {}),
    ...(i.byteLength !== undefined ? { byteLength: i.byteLength } : {}),
    ...(i.fileName !== undefined ? { fileName: i.fileName } : {}),
    pinned: i.pinned,
    comments: i.comments.map((c) => ({ ...c })),
    createdByAccountId: i.createdByAccountId,
    createdAtMs: i.createdMs,
    updatedAtMs: i.updatedMs
  }))
  const routines: Array<ProjectRoutine> = (raw.routines ?? []).map((r) => ({
    id: r.routineId,
    projectId: r.projectId,
    name: r.name,
    scheduleLabel: r.scheduleLabel,
    cronExpression: r.cronExpression,
    timezone: r.timezone,
    prompt: r.prompt,
    enabled: r.enabled,
    lastRunAtMs: r.lastRunMs ?? null,
    nextRunAtMs: r.nextRunMs ?? null,
    lastStatus: r.lastStatus,
    lastSpawnedConversationId: r.lastSpawnedConversationId ?? null,
    ...(r.misfireWindowMs !== undefined ? { misfireWindowMs: r.misfireWindowMs } : {}),
    ...(r.overlapPolicy !== undefined ? { overlapPolicy: r.overlapPolicy } : {}),
    ...(r.maxRetries !== undefined ? { maxRetries: r.maxRetries } : {}),
    createdAtMs: r.createdMs,
    updatedAtMs: r.updatedMs
  }))
  const connectors: Array<ProjectConnector> = (raw.connectors ?? []).map((c) => ({
    id: c.connectorId,
    projectId: c.projectId,
    connectorSlug: c.connectorSlug,
    name: c.name,
    category: c.category,
    description: c.description,
    enabled: c.enabled,
    configJson: c.configJson,
    connectedAtMs: c.connectedMs,
    updatedAtMs: c.updatedMs
  }))
  const prsByConv = new Map<string, Array<ProjectPullRequest>>()
  for (const pr of pullRequests) {
    const list = prsByConv.get(pr.conversationId) ?? []
    list.push(pr)
    prsByConv.set(pr.conversationId, list)
  }
  const artsByConv = new Map<string, number>()
  for (const item of libraryItems) {
    if (item.sourceConversationId) {
      artsByConv.set(item.sourceConversationId, (artsByConv.get(item.sourceConversationId) ?? 0) + 1)
    }
  }
  const threads: Array<ProjectThreadSummary> = (raw.threads ?? [])
    .filter(
      (t) =>
        t.externalId !== raw.coordinatorConversationId &&
        t.threadRole !== "project_coordinator" &&
        ((t.lastEventSeq !== undefined
          ? t.lastEventSeq > 0
          : t.title.trim().length > 0) ||
          (t.threadRole === "project_thread" && t.title.trim().length > 0))
    )
    .map((t) => ({
      conversationId: t.externalId,
      projectId: t.projectId ?? project.id,
      teamId: t.teamId ?? project.teamId,
      title: t.title.trim() || (t.branchName ? t.branchName.replace(/^oa\//, "") : "Project thread"),
      branchName: t.branchName ?? `oa/${t.externalId.slice(-8)}`,
      executionTarget: t.executionTarget ?? "cloud",
      desktopHostId: t.desktopHostId ?? null,
      triageState: t.triageState ?? "idle",
      triageSummary: t.triageSummary ?? "",
      blockedQuestion: t.blockedQuestion ?? null,
      progressDone: t.progressDone ?? 0,
      progressTotal: t.progressTotal ?? 0,
      model: t.threadModel ?? project.threadModel ?? project.defaultModel ?? "",
      effort: t.threadEffort ?? project.threadEffort ?? "medium",
      providerAccountId: t.providerAccountId ?? project.threadProviderAccountId ?? null,
      ...(t.harness !== undefined ? { harness: t.harness } : {}),
      ...(t.providerCapabilities !== undefined
        ? { providerCapabilities: t.providerCapabilities }
        : {}),
      artifactCount: artsByConv.get(t.externalId) ?? 0,
      unread: t.unread ?? false,
      prs: [...(prsByConv.get(t.externalId) ?? [])],
      createdAtMs: t.createdMs,
      updatedAtMs: t.updatedMs
    }))
  const activity: Array<ProjectActivityEntry> = (raw.activity ?? []).map((a) => ({
    projectId: a.projectId,
    teamId: a.teamId ?? null,
    actorAccountId: a.actorAccountId,
    action: a.action,
    summary: a.summary,
    createdAtMs: a.createdMs
  }))
  return {
    project,
    coordinatorConversationId: raw.coordinatorConversationId,
    threads,
    pullRequests,
    libraryItems,
    routines,
    connectors,
    activity,
    usage: {
      totalThreads: threads.length,
      workingThreads: threads.filter((t) => t.triageState === "working").length,
      waitingThreads: threads.filter((t) => t.triageState === "waiting_on_user").length,
      reviewThreads: threads.filter((t) => t.triageState === "ready_for_review").length,
      resolvedThreads: threads.filter((t) => t.triageState === "resolved").length,
      openPrs: pullRequests.filter(
        (p) => p.status === "draft" || p.status === "open" || p.status === "approved"
      ).length,
      mergedPrs: pullRequests.filter((p) => p.status === "merged").length,
      artifactCount: libraryItems.filter((i) => i.kind === "artifact").length,
      activeRoutines: routines.filter((r) => r.enabled).length,
      connectedServices: connectors.filter((c) => c.enabled).length,
      totalTurns: raw.totalTurns
    }
  }
}

export class ProjectWorkspaceQuery extends Query.StreamService<ProjectWorkspaceQuery>()(
  "openagents/ProjectWorkspaceQuery",
  {
    args: {
      projectId: Schema.String,
      refresh: Schema.Number
    },
    success: ProjectWorkspaceResult,
    error: WorkspaceQueryError,
    idleTimeToLive: "0 millis"
  }
) {
  static readonly makeLayerConvex = (
    onWorkspaceLoaded?: ((bundle: ProjectWorkspaceBundle) => void) | undefined,
    opts?: {
      readonly isSignedOut?: (() => Effect.Effect<boolean>) | undefined
    }
  ): Layer.Layer<ProjectWorkspaceQuery, never, ConvexBrowserClient> =>
    this.toLayer(
      Effect.gen(function*() {
        const convex = yield* ConvexBrowserClient
        const notify = (res: ProjectWorkspaceResult): ProjectWorkspaceResult => {
          if (res.workspace !== null && onWorkspaceLoaded !== undefined) {
            onWorkspaceLoaded(res.workspace)
          }
          return res
        }
        return ({ projectId }) => {
          const clean = projectId.trim()
          if (clean.length === 0) return Stream.succeed({ workspace: null })
          return Stream.unwrap(
            Effect.gen(function*() {
              const conn = yield* convex.getClient()
              if (conn === null) {
                if (opts?.isSignedOut !== undefined && (yield* opts.isSignedOut())) {
                  return Stream.fail(
                    queryError(
                      "Sign in to your OpenAgents account to sync cloud workspaces.",
                      401,
                      "unauthenticated"
                    )
                  )
                }
                return Stream.fromEffect(
                  fetchProjectWorkspaceRest(clean).pipe(Effect.map(notify))
                )
              }
              return conn.client
                .reactiveQuery(refs.public.projectWorkspace.getWorkspace, { projectId: clean })
                .pipe(
                  Stream.map((doc): ProjectWorkspaceResult =>
                    notify({
                      workspace:
                        doc !== null && typeof doc === "object" && doc.project != null
                          ? mapConvexWorkspace(doc)
                          : null
                    })
                  ),
                  Stream.catch(() =>
                    Stream.fromEffect(fetchProjectWorkspaceRest(clean).pipe(Effect.map(notify)))
                  )
                )
            })
          )
        }
      })
    )

  static readonly layerConvex: Layer.Layer<
    ProjectWorkspaceQuery,
    never,
    ConvexBrowserClient
  > = ProjectWorkspaceQuery.makeLayerConvex()

  static readonly layerBrowser = this.toLayer(({ projectId }) => {
    const clean = projectId.trim()
    if (clean.length === 0) return Stream.succeed({ workspace: null })
    return Stream.fromEffect(fetchProjectWorkspaceRest(clean))
  })

  static readonly layerSsr = this.toLayer(() => Stream.succeed({ workspace: null }))
}

export const ProjectMcpStateResult = Schema.Struct({
  connectors: Schema.Array(ProjectMcpConnectorSummary),
  tools: Schema.Array(ProjectMcpToolSummary),
  authChallenges: Schema.Array(ProjectMcpAuthChallenge),
  error: Schema.NullOr(Schema.String)
})
export type ProjectMcpStateResult = typeof ProjectMcpStateResult.Type

const EMPTY_PROJECT_MCP_STATE: ProjectMcpStateResult = {
  connectors: [],
  tools: [],
  authChallenges: [],
  error: null
}

export class ProjectMcpStateQuery extends Query.Service<ProjectMcpStateQuery>()(
  "openagents/ProjectMcpStateQuery",
  {
    args: {
      projectId: Schema.String,
      refresh: Schema.optional(Schema.Number),
      refreshTools: Schema.optional(Schema.Boolean)
    },
    success: ProjectMcpStateResult,
    error: WorkspaceQueryError,
    staleTime: "15 seconds"
  }
) {
  static readonly makeLayerBrowser = (opts?: {
    readonly isSignedOut?: (() => Effect.Effect<boolean>) | undefined
  }): Layer.Layer<ProjectMcpStateQuery> =>
    this.toLayer(({ projectId, refreshTools }) =>
      Effect.gen(function*() {
        const clean = projectId.trim()
        if (clean.length === 0) return EMPTY_PROJECT_MCP_STATE
        if (opts?.isSignedOut !== undefined && (yield* opts.isSignedOut())) {
          return {
            ...EMPTY_PROJECT_MCP_STATE,
            error: "Sign in to load project connectors."
          }
        }
        return yield* Effect.promise(async (): Promise<ProjectMcpStateResult> => {
          try {
            const enc = encodeURIComponent(clean)
            const connRes = await fetch(`/api/projects/${enc}/mcp/connectors`, {
              cache: "no-store"
            })
            if (!connRes.ok) {
              return {
                ...EMPTY_PROJECT_MCP_STATE,
                error:
                  connRes.status === 401 || connRes.status === 403
                    ? "Sign in to load project connectors."
                    : `Could not load connectors (HTTP ${connRes.status}).`
              }
            }
            const connData = (await connRes.json().catch(() => ({}))) as {
              readonly connectors?: ReadonlyArray<Record<string, unknown>>
            }
            const rawConns = Array.isArray(connData.connectors) ? connData.connectors : []
            const connectors = rawConns
              .map((item) => normalizeProjectMcpConnectorSummary(item))
              .filter((item): item is ProjectMcpConnectorSummary => item !== null)

            if (connectors.length === 0) {
              return { connectors: [], tools: [], authChallenges: [], error: null }
            }

            const toolsUrl = refreshTools
              ? `/api/projects/${enc}/mcp/tools?refresh=1`
              : `/api/projects/${enc}/mcp/tools`
            const toolsRes = await fetch(toolsUrl, { cache: "no-store" }).catch(() => null)
            if (!toolsRes || !toolsRes.ok) {
              return { connectors, tools: [], authChallenges: [], error: null }
            }
            const toolsData = (await toolsRes.json().catch(() => ({}))) as {
              readonly tools?: ReadonlyArray<Record<string, unknown>>
              readonly authRequired?: ReadonlyArray<Record<string, unknown>>
              readonly errors?: ReadonlyArray<{ readonly connectorId?: string; readonly message?: string }>
            }
            const tools: Array<ProjectMcpToolSummary> = (
              Array.isArray(toolsData.tools) ? toolsData.tools : []
            )
              .filter(
                (t): t is Record<string, unknown> =>
                  typeof t === "object" &&
                  t !== null &&
                  typeof t["connectorId"] === "string" &&
                  typeof t["name"] === "string"
              )
              .map((t) => ({
                connectorId: String(t["connectorId"]),
                connectorName:
                  typeof t["connectorName"] === "string"
                    ? t["connectorName"]
                    : String(t["connectorId"]),
                qualifiedName:
                  typeof t["qualifiedName"] === "string"
                    ? t["qualifiedName"]
                    : `${String(t["connectorId"])}__${String(t["name"])}`,
                name: String(t["name"]),
                ...(typeof t["description"] === "string" ? { description: t["description"] } : {}),
                ...(typeof t["protocolVersion"] === "string"
                  ? { protocolVersion: t["protocolVersion"] }
                  : {})
              }))
            const authChallenges: Array<ProjectMcpAuthChallenge> = (
              Array.isArray(toolsData.authRequired) ? toolsData.authRequired : []
            )
              .filter(
                (c): c is Record<string, unknown> =>
                  typeof c === "object" &&
                  c !== null &&
                  typeof c["connectorId"] === "string" &&
                  typeof c["authorizeUrl"] === "string"
              )
              .map((c) => ({
                connectorId: String(c["connectorId"]),
                connectorName:
                  typeof c["connectorName"] === "string"
                    ? c["connectorName"]
                    : String(c["connectorId"]),
                authorizeUrl: String(c["authorizeUrl"]),
                reason:
                  typeof c["reason"] === "string" ? c["reason"] : "OAuth authorization required"
              }))
            const firstErr =
              Array.isArray(toolsData.errors) && toolsData.errors.length > 0
                ? toolsData.errors
                  .map((e) => e.message)
                  .filter((m): m is string => typeof m === "string" && m.trim().length > 0)[0] ??
                  null
                : null
            return {
              connectors,
              tools,
              authChallenges,
              error: firstErr
            }
          } catch {
            return {
              ...EMPTY_PROJECT_MCP_STATE,
              error: "Unable to reach OpenAgents Cloud to load connectors."
            }
          }
        })
      })
    )

  static readonly layerBrowser = ProjectMcpStateQuery.makeLayerBrowser()

  static readonly layerSsr = this.toLayer(() => Effect.succeed(EMPTY_PROJECT_MCP_STATE))
}

export class ProjectWorkflowsQuery extends Query.Service<ProjectWorkflowsQuery>()(
  "openagents/ProjectWorkflowsQuery",
  {
    args: {
      projectId: Schema.String,
      refresh: Schema.optional(Schema.Number)
    },
    success: ProjectWorkflowsSnapshot,
    error: WorkspaceQueryError,
    staleTime: "5 seconds"
  }
) {
  static readonly makeLayerBrowser = (opts?: {
    readonly isSignedOut?: (() => Effect.Effect<boolean>) | undefined
  }): Layer.Layer<ProjectWorkflowsQuery> =>
    this.toLayer(({ projectId }) =>
      Effect.gen(function*() {
        const clean = projectId.trim()
        if (clean.length === 0) return EMPTY_PROJECT_WORKFLOWS_SNAPSHOT("")
        if (opts?.isSignedOut !== undefined && (yield* opts.isSignedOut())) {
          return {
            ...EMPTY_PROJECT_WORKFLOWS_SNAPSHOT(clean),
            error: "Sign in to load durable workflows."
          }
        }
        return yield* Effect.promise(async (): Promise<ProjectWorkflowsSnapshot> => {
          try {
            const res = await fetch(
              `/api/projects/${encodeURIComponent(clean)}/workflows`,
              { cache: "no-store" }
            )
            if (!res.ok) {
              return {
                ...EMPTY_PROJECT_WORKFLOWS_SNAPSHOT(clean),
                error:
                  res.status === 401 || res.status === 403
                    ? "Sign in to load durable workflows."
                    : `Could not load workflows (HTTP ${res.status}).`
              }
            }
            const raw = (await res.json().catch(() => null)) as Partial<ProjectWorkflowsSnapshot> | null
            if (!raw || typeof raw !== "object") {
              return EMPTY_PROJECT_WORKFLOWS_SNAPSHOT(clean)
            }
            return {
              projectId: typeof raw.projectId === "string" ? raw.projectId : clean,
              workflows: Array.isArray(raw.workflows) ? [...raw.workflows] : [],
              runs: Array.isArray(raw.runs) ? [...raw.runs] : [],
              openQuestions: Array.isArray(raw.openQuestions) ? [...raw.openQuestions] : [],
              deliveries: Array.isArray(raw.deliveries) ? [...raw.deliveries] : [],
              error: typeof raw.error === "string" ? raw.error : null
            }
          } catch {
            return {
              ...EMPTY_PROJECT_WORKFLOWS_SNAPSHOT(clean),
              error: "Unable to reach OpenAgents Cloud to load workflows."
            }
          }
        })
      })
    )

  static readonly layerBrowser = ProjectWorkflowsQuery.makeLayerBrowser()

  static readonly layerSsr = this.toLayer(({ projectId }) =>
    Effect.succeed(EMPTY_PROJECT_WORKFLOWS_SNAPSHOT(projectId))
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
  ProjectsQuery.layerBrowser,
  ProjectWorkspaceQuery.layerBrowser,
  ProjectMcpStateQuery.layerBrowser,
  ProjectWorkflowsQuery.layerBrowser,
  AccountBalancesQuery.layerBrowser,
  UsageSummaryQuery.layerBrowser,
  IntrospectQuery.layerBrowser,
  DesktopQueriesWeb,
  DiagnosticsQueriesBrowser,
  MobilePushQueriesBrowser,
  ProviderAccountQueriesBrowser,
  BriefingsQueriesBrowser,
  SovereignIdentityQueriesBrowser,
  SourceControlQueriesBrowser,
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
  ProjectsQuery.layerConvex,
  ProjectWorkspaceQuery.layerConvex,
  ProjectMcpStateQuery.layerBrowser,
  ProjectWorkflowsQuery.layerBrowser,
  AccountBalancesQuery.layerConvex,
  UsageSummaryQuery.layerBrowser,
  IntrospectQuery.layerBrowser,
  DesktopQueriesWeb,
  DiagnosticsQueriesBrowser,
  MobilePushQueriesConvexBrowser,
  ProviderAccountQueriesConvexBrowser,
  RuntimeQueriesBrowser,
  BrowserSessionQueriesBrowser,
  ConsumerAppsQueriesBrowser,
  BriefingsQueriesBrowser,
  SovereignIdentityQueriesBrowser,
  SourceControlQueriesBrowser,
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
  ProjectsQuery.layerSsr,
  ProjectWorkspaceQuery.layerSsr,
  ProjectMcpStateQuery.layerSsr,
  ProjectWorkflowsQuery.layerSsr,
  AccountBalancesQuery.layerSsr,
  UsageSummaryQuery.layerSsr,
  IntrospectQuery.layerSsr,
  DesktopQueriesWeb,
  DiagnosticsQueriesSsr,
  MobilePushQueriesSsr,
  ProviderAccountQueriesSsr,
  RuntimeQueriesSsr,
  BrowserSessionQueriesSsr,
  ConsumerAppsQueriesSsr,
  BriefingsQueriesSsr,
  SovereignIdentityQueriesSsr,
  SourceControlQueriesSsr,
  PublicProjectQueriesSsr,
  PlatformCapabilitiesQuery.layerAuto
)
