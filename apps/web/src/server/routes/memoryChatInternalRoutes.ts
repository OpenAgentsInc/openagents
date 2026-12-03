/**
 * Hash-Chained Memory Ledger (`/api/memory/*`, `/api/internal/memory/*`) & Tenant-Scoped Cross-Chat Reading (`/api/internal/chats/*`) HTTP routes.
 */
import { Effect, Layer, Schema } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import type { ConversationSummary } from "@openagentsinc/shared/cloud-wire.ts"
import {
  ForgetMemoryFactRequest,
  type MemoryScope,
  type MemoryScopeTarget,
  RememberMemoryFactRequest,
  ReviseMemoryFactRequest
} from "@openagentsinc/shared/memory-ledger.ts"
import {
  clampChatListLimit,
  clampChatReadChars,
  clampChatSearchLimit,
  foldChatEventsToMessages,
  MAX_CHAT_LIST_LIMIT,
  searchAndRankChats
} from "@openagentsinc/shared/project-chats.ts"
import { loadAllConversationEvents } from "../SessionEventStore.ts"
import {
  ApiRouteSharedContext,
  ApiRouteSharedContextLive,
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError,
  verifySandboxBridgeToken
} from "../http/apiRouteHelpers.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_GET_MEMORY_FACTS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/memory/facts",
  authScope: "authenticated",
  summary: "Search hash-chained memory facts across session, user, project, or team scopes"
}

const ROUTE_REMEMBER_MEMORY_FACT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/memory/facts",
  authScope: "authenticated",
  summary: "Append a new fact into the hash-chained memory ledger"
}

const ROUTE_REVISE_MEMORY_FACT: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/memory/facts",
  authScope: "authenticated",
  summary: "Revise an existing fact in the hash-chained memory ledger"
}

const ROUTE_FORGET_MEMORY_FACT: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/memory/facts",
  authScope: "authenticated",
  summary: "Forget a memory fact while preserving hash-chain integrity"
}

const ROUTE_VERIFY_MEMORY: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/memory/verify",
  authScope: "authenticated",
  summary: "Verify cryptographic hash-chain integrity of a memory ledger scope"
}

const ROUTE_INTERNAL_GET_MEMORY_FACTS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/internal/memory/facts",
  authScope: "internal_secret",
  summary: "Sandbox-bridge internal search of tenant memory facts"
}

const ROUTE_INTERNAL_REMEMBER_MEMORY_FACT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/internal/memory/facts",
  authScope: "internal_secret",
  summary: "Sandbox-bridge internal append to tenant memory ledger"
}

const ROUTE_INTERNAL_REVISE_MEMORY_FACT: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/internal/memory/facts",
  authScope: "internal_secret",
  summary: "Sandbox-bridge internal revision of tenant memory fact"
}

const ROUTE_INTERNAL_FORGET_MEMORY_FACT: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/internal/memory/facts",
  authScope: "internal_secret",
  summary: "Sandbox-bridge internal removal of tenant memory fact"
}

const ROUTE_INTERNAL_VERIFY_MEMORY: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/internal/memory/verify",
  authScope: "internal_secret",
  summary: "Sandbox-bridge internal verification of tenant memory hash chain"
}

const ROUTE_INTERNAL_CHATS_LIST: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/internal/chats/list",
  authScope: "internal_secret",
  summary: "List tenant-scoped project or account conversations for oa-chats tool"
}

const ROUTE_INTERNAL_CHATS_READ: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/internal/chats/read",
  authScope: "internal_secret",
  summary: "Read folded messages from a tenant-authorized conversation for oa-chats tool"
}

const ROUTE_INTERNAL_CHATS_SEARCH: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/internal/chats/search",
  authScope: "internal_secret",
  summary: "Search and rank messages across tenant-authorized conversations for oa-chats tool"
}

export const MEMORY_CHAT_INTERNAL_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_GET_MEMORY_FACTS,
  ROUTE_REMEMBER_MEMORY_FACT,
  ROUTE_REVISE_MEMORY_FACT,
  ROUTE_FORGET_MEMORY_FACT,
  ROUTE_VERIFY_MEMORY,
  ROUTE_INTERNAL_GET_MEMORY_FACTS,
  ROUTE_INTERNAL_REMEMBER_MEMORY_FACT,
  ROUTE_INTERNAL_REVISE_MEMORY_FACT,
  ROUTE_INTERNAL_FORGET_MEMORY_FACT,
  ROUTE_INTERNAL_VERIFY_MEMORY,
  ROUTE_INTERNAL_CHATS_LIST,
  ROUTE_INTERNAL_CHATS_READ,
  ROUTE_INTERNAL_CHATS_SEARCH
]

const parseMemoryScopeParam = (raw: string | null): MemoryScope | undefined | "invalid" => {
  if (raw === null || raw.trim().length === 0) return undefined
  const v = raw.trim()
  if (v === "session" || v === "user" || v === "project" || v === "team") return v
  return "invalid"
}

const InternalRememberMemoryFactRequest = Schema.Struct({
  ...RememberMemoryFactRequest.fields,
  accountId: Schema.optional(Schema.String)
})

const InternalReviseMemoryFactRequest = Schema.Struct({
  ...ReviseMemoryFactRequest.fields,
  accountId: Schema.optional(Schema.String)
})

const InternalForgetMemoryFactRequest = Schema.Struct({
  ...ForgetMemoryFactRequest.fields,
  accountId: Schema.optional(Schema.String)
})

const ChatListScope = Schema.Literals(["project", "account"])

const InternalChatsListRequest = Schema.Struct({
  accountId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  scope: Schema.optional(ChatListScope),
  limit: Schema.optional(Schema.Number),
  includeArchived: Schema.optional(Schema.Boolean),
  includeEmpty: Schema.optional(Schema.Boolean)
})

const InternalChatsReadRequest = Schema.Struct({
  accountId: Schema.optional(Schema.String),
  conversationId: Schema.String,
  tail: Schema.optional(Schema.Number),
  maxChars: Schema.optional(Schema.Number)
})

const InternalChatsSearchRequest = Schema.Struct({
  accountId: Schema.optional(Schema.String),
  query: Schema.String,
  projectId: Schema.optional(Schema.String),
  teamId: Schema.optional(Schema.String),
  scope: Schema.optional(ChatListScope),
  limit: Schema.optional(Schema.Number),
  includeArchived: Schema.optional(Schema.Boolean)
})

const resolveInternalAccountId = (
  req: HttpServerRequest.HttpServerRequest,
  url?: URL,
  bodyAccountId?: string
): string | null => {
  const headerVal = req.headers["x-oa-account-id"]
  const fromHeader = typeof headerVal === "string" ? headerVal.trim() : ""
  if (fromHeader.length > 0) return fromHeader
  const fromQuery = url ? (url.searchParams.get("accountId") ?? "").trim() : ""
  if (fromQuery.length > 0) return fromQuery
  const fromBody = (bodyAccountId ?? "").trim()
  return fromBody.length > 0 ? fromBody : null
}

const parseForgetFromQuery = (url: URL) => {
  const queryKey = (url.searchParams.get("key") ?? "").trim()
  const queryScope = parseMemoryScopeParam(url.searchParams.get("scope"))
  if (queryKey.length === 0 && queryScope === undefined) {
    return { kind: "none" as const }
  }
  if (queryScope === "invalid" || queryScope === undefined) {
    return { kind: "invalid_scope" as const }
  }
  const ownerKey =
    (url.searchParams.get("ownerKey") ?? url.searchParams.get("owner_key") ?? "").trim() ||
    undefined
  const nowMsRaw = url.searchParams.get("nowMs")
  const nowMs =
    nowMsRaw !== null && nowMsRaw.trim().length > 0 && Number.isFinite(Number(nowMsRaw))
      ? Number(nowMsRaw)
      : undefined
  const payload: ForgetMemoryFactRequest = {
    scope: queryScope,
    ...(ownerKey !== undefined ? { ownerKey } : {}),
    key: queryKey,
    ...(nowMs !== undefined ? { nowMs } : {})
  }
  return { kind: "payload" as const, payload }
}

export const MemoryChatInternalRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const {
      store,
      teamProjectStore,
      projectWorkspaceStore,
      memoryStore,
      authenticate
    } = yield* ApiRouteSharedContext

    const handleSearchFacts = (
      req: HttpServerRequest.HttpServerRequest,
      accountId: string
    ) =>
      Effect.gen(function*() {
        const url = new URL(req.url, "http://localhost")
        const scope = parseMemoryScopeParam(url.searchParams.get("scope"))
        if (scope === "invalid") {
          return yield* jsonResponse(
            {
              error: 'Invalid memory scope. Expected one of: "session", "user", "project", "team".',
              code: "invalid_scope"
            },
            400
          )
        }
        const ownerKey =
          (url.searchParams.get("ownerKey") ?? url.searchParams.get("owner_key") ?? "").trim() ||
          undefined
        const query =
          (url.searchParams.get("q") ?? url.searchParams.get("query") ?? "").trim() || undefined
        const limitRaw = url.searchParams.get("limit")
        const limit =
          limitRaw !== null && limitRaw.trim().length > 0 && Number.isFinite(Number(limitRaw))
            ? Number(limitRaw)
            : undefined
        const nowMsRaw = url.searchParams.get("nowMs")
        const nowMs =
          nowMsRaw !== null && nowMsRaw.trim().length > 0 && Number.isFinite(Number(nowMsRaw))
            ? Number(nowMsRaw)
            : undefined

        const sessionId = (url.searchParams.get("sessionId") ?? "").trim()
        const projectId = (url.searchParams.get("projectId") ?? "").trim()
        const teamId = (url.searchParams.get("teamId") ?? "").trim()
        let scopes: Array<MemoryScopeTarget> | undefined
        if (
          scope === undefined &&
          (sessionId.length > 0 || projectId.length > 0 || teamId.length > 0)
        ) {
          scopes = [{ scope: "user", ownerKey: accountId }]
          if (sessionId.length > 0) scopes.push({ scope: "session", ownerKey: sessionId })
          if (projectId.length > 0) scopes.push({ scope: "project", ownerKey: projectId })
          if (teamId.length > 0) scopes.push({ scope: "team", ownerKey: teamId })
        }

        const result = yield* memoryStore.searchFacts(accountId, {
          ...(scope !== undefined ? { scope } : {}),
          ...(ownerKey !== undefined ? { ownerKey } : {}),
          ...(scopes !== undefined ? { scopes } : {}),
          ...(query !== undefined ? { query } : {}),
          ...(limit !== undefined ? { limit } : {}),
          ...(nowMs !== undefined ? { nowMs } : {})
        })
        return yield* jsonResponse(
          {
            ok: true,
            mode: memoryStore.mode,
            ...result
          },
          200,
          { "cache-control": "no-store" }
        )
      })

    const handleVerifyChain = (
      req: HttpServerRequest.HttpServerRequest,
      accountId: string
    ) =>
      Effect.gen(function*() {
        const url = new URL(req.url, "http://localhost")
        const scopeParam = parseMemoryScopeParam(url.searchParams.get("scope"))
        if (scopeParam === "invalid") {
          return yield* jsonResponse(
            {
              error: 'Invalid memory scope. Expected one of: "session", "user", "project", "team".',
              code: "invalid_scope"
            },
            400
          )
        }
        const scope: MemoryScope = scopeParam ?? "user"
        const ownerKey =
          (url.searchParams.get("ownerKey") ?? url.searchParams.get("owner_key") ?? "").trim() ||
          undefined
        const result = yield* memoryStore.verifyChain(accountId, {
          scope,
          ...(ownerKey !== undefined ? { ownerKey } : {})
        })
        return yield* jsonResponse(
          {
            mode: memoryStore.mode,
            ...result
          },
          200,
          { "cache-control": "no-store" }
        )
      })

    const resolveChatsAccountId = (
      req: HttpServerRequest.HttpServerRequest,
      bodyAccountId?: string
    ) =>
      Effect.gen(function*() {
        const rawSandboxHeader =
          typeof req.headers["x-oa-sandbox-token"] === "string"
            ? req.headers["x-oa-sandbox-token"].trim()
            : ""
        if (verifySandboxBridgeToken(req)) {
          const headerVal = req.headers["x-oa-account-id"]
          const fromHeader = typeof headerVal === "string" ? headerVal.trim() : ""
          const fromBody = (bodyAccountId ?? "").trim()
          const resolved = fromHeader.length > 0 ? fromHeader : fromBody
          if (resolved.length === 0) {
            return {
              ok: false as const,
              status: 400,
              error: "accountId is required for bridge-authenticated chat requests"
            }
          }
          return { ok: true as const, accountId: resolved }
        }
        if (rawSandboxHeader.length > 0) {
          return { ok: false as const, status: 401, error: "Unauthorized sandbox chat request" }
        }
        const principal = yield* authenticate(req)
        return { ok: true as const, accountId: principal.accountId }
      })

    const resolveScopedConversations = (opts: {
      readonly accountId: string
      readonly projectId?: string | undefined
      readonly teamId?: string | undefined
      readonly scope?: "project" | "account" | undefined
      readonly limit: number
      readonly includeArchived: boolean
      readonly includeEmpty: boolean
    }) =>
      Effect.gen(function*() {
        const rawProjectId = (opts.projectId ?? "").trim()
        const rawTeamId = (opts.teamId ?? "").trim()
        const scope: "project" | "account" =
          opts.scope ?? (rawProjectId.length > 0 ? "project" : "account")
        const effectiveProjectId =
          scope === "account"
            ? undefined
            : rawProjectId.length > 0
              ? rawProjectId
              : undefined

        const wsBundle =
          effectiveProjectId !== undefined
            ? yield* projectWorkspaceStore
                .getWorkspace(opts.accountId, effectiveProjectId)
                .pipe(Effect.orElseSucceed(() => null))
            : null

        let effectiveTeamId: string | undefined =
          rawTeamId.length > 0 ? rawTeamId : (wsBundle?.project.teamId ?? undefined)

        if (effectiveTeamId !== undefined) {
          const allowedTeam = yield* teamProjectStore
            .getTeam(opts.accountId, effectiveTeamId)
            .pipe(Effect.orElseSucceed(() => null))
          if (allowedTeam === null) {
            return {
              scope,
              effectiveProjectId,
              wsBundle: null,
              conversations: [] as ReadonlyArray<ConversationSummary>
            }
          }
        }

        if (effectiveProjectId !== undefined && wsBundle === null) {
          const ownedProject = yield* teamProjectStore
            .getProject(opts.accountId, effectiveProjectId)
            .pipe(Effect.orElseSucceed(() => null))
          if (ownedProject === null) {
            effectiveTeamId = undefined
          }
        }

        const fetchLimit = Math.min(250, Math.max(opts.limit * 2, MAX_CHAT_LIST_LIMIT))
        const rawConvs = yield* store.listConversations(opts.accountId, {
          includeArchived: opts.includeArchived,
          limit: fetchLimit,
          ...(effectiveProjectId !== undefined ? { projectId: effectiveProjectId } : {}),
          ...(effectiveTeamId !== undefined ? { teamId: effectiveTeamId } : {})
        })

        const filtered = opts.includeEmpty
          ? rawConvs
          : rawConvs.filter((c) => c.lastEventId > 0)

        return {
          scope,
          effectiveProjectId,
          wsBundle,
          conversations: filtered.slice(0, opts.limit)
        }
      })

    return [
      declareRoute(
        ROUTE_GET_MEMORY_FACTS,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            return yield* handleSearchFacts(req, principal.accountId)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_REMEMBER_MEMORY_FACT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const payload = yield* decodeJsonBody(RememberMemoryFactRequest, req)
            const receipt = yield* memoryStore.rememberFact(principal.accountId, payload)
            return yield* jsonResponse(receipt, 201, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_REVISE_MEMORY_FACT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const payload = yield* decodeJsonBody(ReviseMemoryFactRequest, req)
            const receipt = yield* memoryStore.reviseFact(principal.accountId, payload)
            return yield* jsonResponse(receipt, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_FORGET_MEMORY_FACT,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            const url = new URL(req.url, "http://localhost")
            const parsed = parseForgetFromQuery(url)
            if (parsed.kind === "invalid_scope") {
              return yield* jsonResponse(
                {
                  error:
                    'Query parameter "scope" must be one of: "session", "user", "project", "team".',
                  code: "invalid_scope"
                },
                400
              )
            }
            const payload =
              parsed.kind === "payload"
                ? parsed.payload
                : yield* decodeJsonBody(ForgetMemoryFactRequest, req)
            const receipt = yield* memoryStore.forgetFact(principal.accountId, payload)
            return yield* jsonResponse(receipt, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_VERIFY_MEMORY,
        (req) =>
          Effect.gen(function*() {
            const principal = yield* authenticate(req)
            return yield* handleVerifyChain(req, principal.accountId)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INTERNAL_GET_MEMORY_FACTS,
        (req) =>
          Effect.gen(function*() {
            if (!verifySandboxBridgeToken(req)) {
              return yield* jsonError(401, "Unauthorized sandbox memory request")
            }
            const url = new URL(req.url, "http://localhost")
            const accountId = resolveInternalAccountId(req, url)
            if (!accountId) {
              return yield* jsonError(
                400,
                "accountId is required for bridge-authenticated memory requests"
              )
            }
            return yield* handleSearchFacts(req, accountId)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INTERNAL_REMEMBER_MEMORY_FACT,
        (req) =>
          Effect.gen(function*() {
            if (!verifySandboxBridgeToken(req)) {
              return yield* jsonError(401, "Unauthorized sandbox memory request")
            }
            const body = yield* decodeJsonBody(InternalRememberMemoryFactRequest, req)
            const accountId = resolveInternalAccountId(req, undefined, body.accountId)
            if (!accountId) {
              return yield* jsonError(
                400,
                "accountId is required for bridge-authenticated memory requests"
              )
            }
            const { accountId: _ignored, ...payload } = body
            const receipt = yield* memoryStore.rememberFact(accountId, payload)
            return yield* jsonResponse(receipt, 201, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INTERNAL_REVISE_MEMORY_FACT,
        (req) =>
          Effect.gen(function*() {
            if (!verifySandboxBridgeToken(req)) {
              return yield* jsonError(401, "Unauthorized sandbox memory request")
            }
            const body = yield* decodeJsonBody(InternalReviseMemoryFactRequest, req)
            const accountId = resolveInternalAccountId(req, undefined, body.accountId)
            if (!accountId) {
              return yield* jsonError(
                400,
                "accountId is required for bridge-authenticated memory requests"
              )
            }
            const { accountId: _ignored, ...payload } = body
            const receipt = yield* memoryStore.reviseFact(accountId, payload)
            return yield* jsonResponse(receipt, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INTERNAL_FORGET_MEMORY_FACT,
        (req) =>
          Effect.gen(function*() {
            if (!verifySandboxBridgeToken(req)) {
              return yield* jsonError(401, "Unauthorized sandbox memory request")
            }
            const url = new URL(req.url, "http://localhost")
            const parsed = parseForgetFromQuery(url)
            if (parsed.kind === "invalid_scope") {
              return yield* jsonResponse(
                {
                  error:
                    'Query parameter "scope" must be one of: "session", "user", "project", "team".',
                  code: "invalid_scope"
                },
                400
              )
            }
            if (parsed.kind === "payload") {
              const accountId = resolveInternalAccountId(req, url)
              if (!accountId) {
                return yield* jsonError(
                  400,
                  "accountId is required for bridge-authenticated memory requests"
                )
              }
              const receipt = yield* memoryStore.forgetFact(accountId, parsed.payload)
              return yield* jsonResponse(receipt, 200, { "cache-control": "no-store" })
            }
            const body = yield* decodeJsonBody(InternalForgetMemoryFactRequest, req)
            const accountId = resolveInternalAccountId(req, url, body.accountId)
            if (!accountId) {
              return yield* jsonError(
                400,
                "accountId is required for bridge-authenticated memory requests"
              )
            }
            const { accountId: _ignored, ...payload } = body
            const receipt = yield* memoryStore.forgetFact(accountId, payload)
            return yield* jsonResponse(receipt, 200, { "cache-control": "no-store" })
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INTERNAL_VERIFY_MEMORY,
        (req) =>
          Effect.gen(function*() {
            if (!verifySandboxBridgeToken(req)) {
              return yield* jsonError(401, "Unauthorized sandbox memory request")
            }
            const url = new URL(req.url, "http://localhost")
            const accountId = resolveInternalAccountId(req, url)
            if (!accountId) {
              return yield* jsonError(
                400,
                "accountId is required for bridge-authenticated memory requests"
              )
            }
            return yield* handleVerifyChain(req, accountId)
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INTERNAL_CHATS_LIST,
        (req) =>
          Effect.gen(function*() {
            const payload = yield* decodeJsonBody(InternalChatsListRequest, req)
            const authRes = yield* resolveChatsAccountId(req, payload.accountId)
            if (!authRes.ok) {
              return yield* jsonError(authRes.status, authRes.error)
            }
            const limit = clampChatListLimit(payload.limit)
            const scoped = yield* resolveScopedConversations({
              accountId: authRes.accountId,
              projectId: payload.projectId,
              teamId: payload.teamId,
              scope: payload.scope,
              limit,
              includeArchived: payload.includeArchived === true,
              includeEmpty: payload.includeEmpty === true
            })

            const threadByConvId = new Map(
              (scoped.wsBundle?.threads ?? []).map((t) => [t.conversationId, t] as const)
            )
            const openPrsByConvId = new Map<string, Set<number>>()
            for (const t of scoped.wsBundle?.threads ?? []) {
              for (const pr of t.prs) {
                if (pr.status !== "merged" && pr.status !== "closed") {
                  const set = openPrsByConvId.get(t.conversationId) ?? new Set<number>()
                  set.add(pr.prNumber)
                  openPrsByConvId.set(t.conversationId, set)
                }
              }
            }
            for (const pr of scoped.wsBundle?.pullRequests ?? []) {
              if (pr.status !== "merged" && pr.status !== "closed") {
                const set = openPrsByConvId.get(pr.conversationId) ?? new Set<number>()
                set.add(pr.prNumber)
                openPrsByConvId.set(pr.conversationId, set)
              }
            }

            const chats = scoped.conversations.map((c) => {
              const thread = threadByConvId.get(c.id)
              const openPrNumbers = Array.from(openPrsByConvId.get(c.id) ?? []).sort(
                (a, b) => a - b
              )
              return {
                id: c.id,
                title: c.title,
                projectId: c.projectId ?? null,
                teamId: c.teamId ?? null,
                pinned: c.pinned,
                archived: c.archived,
                lastEventId: c.lastEventId,
                createdAtMs: c.createdAtMs,
                updatedAtMs: c.updatedAtMs,
                ...(scoped.wsBundle?.coordinatorConversationId === c.id
                  ? { isCoordinator: true }
                  : {}),
                ...(thread !== undefined
                  ? {
                      triageState: thread.triageState,
                      branchName: thread.branchName,
                      triageSummary: thread.triageSummary,
                      openPrNumbers
                    }
                  : openPrNumbers.length > 0
                    ? { openPrNumbers }
                    : {})
              }
            })

            return yield* jsonResponse(
              {
                ok: true,
                scope: scoped.scope,
                projectId: scoped.effectiveProjectId ?? null,
                chats
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INTERNAL_CHATS_READ,
        (req) =>
          Effect.gen(function*() {
            const payload = yield* decodeJsonBody(InternalChatsReadRequest, req)
            const authRes = yield* resolveChatsAccountId(req, payload.accountId)
            if (!authRes.ok) {
              return yield* jsonError(authRes.status, authRes.error)
            }
            const conversationId = payload.conversationId.trim()
            if (conversationId.length === 0) {
              return yield* jsonError(400, "conversationId is required")
            }

            const conv = yield* store.getConversation(authRes.accountId, conversationId)
            if (conv === null) {
              return yield* jsonError(404, "Conversation not found")
            }
            if (conv.account !== authRes.accountId) {
              const allowedTeam =
                conv.teamId && conv.teamId.trim().length > 0
                  ? yield* teamProjectStore
                      .getTeam(authRes.accountId, conv.teamId)
                      .pipe(Effect.orElseSucceed(() => null))
                  : null
              if (allowedTeam === null) {
                return yield* jsonError(404, "Conversation not found")
              }
            }

            const events = yield* loadAllConversationEvents(
              store,
              authRes.accountId,
              conversationId
            )
            const folded = foldChatEventsToMessages(events, {
              tail: payload.tail,
              maxChars: clampChatReadChars(payload.maxChars)
            })

            return yield* jsonResponse(
              {
                ok: true,
                conversation: {
                  id: conv.id,
                  title: conv.title,
                  projectId: conv.projectId ?? null,
                  updatedAtMs: conv.updatedAtMs
                },
                messages: folded.messages,
                totalMessages: folded.totalMessages,
                truncated: folded.truncated
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      ),

      declareRoute(
        ROUTE_INTERNAL_CHATS_SEARCH,
        (req) =>
          Effect.gen(function*() {
            const payload = yield* decodeJsonBody(InternalChatsSearchRequest, req)
            const authRes = yield* resolveChatsAccountId(req, payload.accountId)
            if (!authRes.ok) {
              return yield* jsonError(authRes.status, authRes.error)
            }
            const query = payload.query.trim()
            if (query.length === 0) {
              return yield* jsonError(400, "query is required")
            }

            const scoped = yield* resolveScopedConversations({
              accountId: authRes.accountId,
              projectId: payload.projectId,
              teamId: payload.teamId,
              scope: payload.scope,
              limit: MAX_CHAT_LIST_LIMIT,
              includeArchived: payload.includeArchived === true,
              includeEmpty: false
            })

            const candidates = yield* Effect.forEach(
              scoped.conversations,
              (conv) =>
                loadAllConversationEvents(store, authRes.accountId, conv.id).pipe(
                  Effect.map((events) => ({
                    conversationId: conv.id,
                    title: conv.title,
                    projectId: conv.projectId ?? null,
                    updatedAtMs: conv.updatedAtMs,
                    messages: foldChatEventsToMessages(events).messages
                  })),
                  Effect.orElseSucceed(() => ({
                    conversationId: conv.id,
                    title: conv.title,
                    projectId: conv.projectId ?? null,
                    updatedAtMs: conv.updatedAtMs,
                    messages: [] as ReadonlyArray<never>
                  }))
                ),
              { concurrency: 6 }
            )

            const results = searchAndRankChats(candidates, query, {
              limit: clampChatSearchLimit(payload.limit)
            })

            return yield* jsonResponse(
              {
                ok: true,
                query,
                scope: scoped.scope,
                projectId: scoped.effectiveProjectId ?? null,
                scanned: scoped.conversations.length,
                results
              },
              200,
              { "cache-control": "no-store" }
            )
          }).pipe(Effect.catch(mapAnyError))
      )
    ]
  })
).pipe(Layer.provide(ApiRouteSharedContextLive))
