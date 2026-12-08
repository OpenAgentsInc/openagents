// Firm reason: 1 (Modular HTTP routes for Wave 2 Scoped Memory, Hybrid Context Selection, and /v1/memory_stores parity).
import { Effect } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import type { LocalSessionHarness } from "@openagentsinc/shared/interactions.ts"
import type { MemoryScope } from "@openagentsinc/shared/memory-ledger.ts"
import {
  ContextSelectRequestSchema,
  CreateMemoryStoreRequestSchema,
  IngestProjectContextRequestSchema,
  PatchMemoryEntryRequestSchema,
  ScopedMemoryMutationRequestSchema,
  WriteMemoryEntryRequestSchema,
  type ProResourceOwnerScope
} from "@openagentsinc/shared/pro-context.ts"
import { Auth } from "../Auth.ts"
import {
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError
} from "../http/apiRouteHelpers.ts"
import { InteractionService } from "../InteractionService.ts"
import { ProContextError, ProContextService } from "../ProContextService.ts"
import { buildSessionStartHydration } from "../proSessionHydration.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_SESSION_START_CONTEXT: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/context/session-start",
  authScope: "authenticated",
  summary: "Hydrate cross-repo user/project/team memories, RAG context, and pending Interaction resumes for CLI/Desktop SessionStart"
}

const ROUTE_GET_SCOPED_MEMORY: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/scopes/:scope/:scopeId/memory",
  authScope: "authenticated",
  summary: "List hash-chained memory facts, conflicts, and attached memory stores for a scope"
}

const ROUTE_POST_SCOPED_MEMORY: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/scopes/:scope/:scopeId/memory",
  authScope: "authenticated",
  summary: "Mutate scoped memory (remember | revise | forget) with secret scanning and RAG chunk sync"
}

const ROUTE_SELECT_PROJECT_CONTEXT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/context/select",
  authScope: "team_member",
  summary: "ACL-before-rank hybrid BM25 + vector ContextSelection and EvidenceGraph across project, user, and team sources"
}

const ROUTE_INGEST_PROJECT_CONTEXT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/context/ingest",
  authScope: "team_member",
  summary: "Ingest ConnectorMount documents into project RAG chunks with pluggable HTTP embeddings, offline fallback, and EvidenceGraph provenance"
}

const ROUTE_V1_CREATE_MEMORY_STORE: DeclaredRouteSpec = {
  method: "POST",
  path: "/v1/memory_stores",
  authScope: "authenticated",
  summary: "Create a /v1/memory_stores container (memstore_)"
}

const ROUTE_V1_LIST_MEMORY_STORES: DeclaredRouteSpec = {
  method: "GET",
  path: "/v1/memory_stores",
  authScope: "authenticated",
  summary: "List authorized /v1/memory_stores containers"
}

const ROUTE_V1_GET_MEMORY_STORE: DeclaredRouteSpec = {
  method: "GET",
  path: "/v1/memory_stores/:id",
  authScope: "authenticated",
  summary: "Retrieve a /v1/memory_stores container by ID"
}

const ROUTE_V1_ARCHIVE_MEMORY_STORE: DeclaredRouteSpec = {
  method: "POST",
  path: "/v1/memory_stores/:id/archive",
  authScope: "authenticated",
  summary: "Archive a /v1/memory_stores container"
}

const ROUTE_V1_WRITE_MEMORY_ENTRY: DeclaredRouteSpec = {
  method: "POST",
  path: "/v1/memory_stores/:id/memories",
  authScope: "authenticated",
  summary: "Write or update a path-addressed memory entry with SHA-256 precondition checks"
}

const ROUTE_V1_LIST_MEMORY_ENTRIES: DeclaredRouteSpec = {
  method: "GET",
  path: "/v1/memory_stores/:id/memories",
  authScope: "authenticated",
  summary: "List path-addressed memory entries in a memory store"
}

const ROUTE_V1_GET_MEMORY_ENTRY: DeclaredRouteSpec = {
  method: "GET",
  path: "/v1/memory_stores/:id/memories/:mid",
  authScope: "authenticated",
  summary: "Retrieve a single memory entry by ID"
}

const ROUTE_V1_PATCH_MEMORY_ENTRY: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/v1/memory_stores/:id/memories/:mid",
  authScope: "authenticated",
  summary: "Update a memory entry with optimistic expected_content_sha256 concurrency"
}

const ROUTE_V1_DELETE_MEMORY_ENTRY: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/v1/memory_stores/:id/memories/:mid",
  authScope: "authenticated",
  summary: "Delete a memory entry and record a deletion version"
}

const ROUTE_V1_LIST_MEMORY_VERSIONS: DeclaredRouteSpec = {
  method: "GET",
  path: "/v1/memory_stores/:id/memory_versions",
  authScope: "authenticated",
  summary: "List immutable memory store version history"
}

const ROUTE_V1_GET_MEMORY_VERSION: DeclaredRouteSpec = {
  method: "GET",
  path: "/v1/memory_stores/:id/memory_versions/:vid",
  authScope: "authenticated",
  summary: "Retrieve a single memory store version"
}

const ROUTE_V1_REDACT_MEMORY_VERSION: DeclaredRouteSpec = {
  method: "POST",
  path: "/v1/memory_stores/:id/memory_versions/:vid/redact",
  authScope: "authenticated",
  summary: "Permanently redact content of a historical memory version"
}

export const PRO_CONTEXT_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_SESSION_START_CONTEXT,
  ROUTE_GET_SCOPED_MEMORY,
  ROUTE_POST_SCOPED_MEMORY,
  ROUTE_SELECT_PROJECT_CONTEXT,
  ROUTE_INGEST_PROJECT_CONTEXT,
  ROUTE_V1_CREATE_MEMORY_STORE,
  ROUTE_V1_LIST_MEMORY_STORES,
  ROUTE_V1_GET_MEMORY_STORE,
  ROUTE_V1_ARCHIVE_MEMORY_STORE,
  ROUTE_V1_WRITE_MEMORY_ENTRY,
  ROUTE_V1_LIST_MEMORY_ENTRIES,
  ROUTE_V1_GET_MEMORY_ENTRY,
  ROUTE_V1_PATCH_MEMORY_ENTRY,
  ROUTE_V1_DELETE_MEMORY_ENTRY,
  ROUTE_V1_LIST_MEMORY_VERSIONS,
  ROUTE_V1_GET_MEMORY_VERSION,
  ROUTE_V1_REDACT_MEMORY_VERSION
]

export const normalizeV1AuthHeaders = (
  headers: Readonly<Record<string, string | undefined>>
): Readonly<Record<string, string | undefined>> => {
  const apiKey = (headers["x-api-key"] ?? "").trim()
  if (!headers["authorization"] && apiKey.length > 0) {
    return { ...headers, authorization: `Bearer ${apiKey}` }
  }
  return headers
}

const parseScopeParam = (raw: string | undefined): MemoryScope | null => {
  const v = (raw ?? "").trim()
  if (v === "session" || v === "user" || v === "project" || v === "team") return v
  return null
}

const parseOwnerScope = (raw: string | null): ProResourceOwnerScope | undefined => {
  const v = (raw ?? "").trim()
  if (v === "account" || v === "project" || v === "team") return v
  return undefined
}

const parseHarnessParam = (raw: string | null): LocalSessionHarness | undefined => {
  const v = (raw ?? "").trim()
  if (v === "claude" || v === "codex" || v === "openagents-desktop" || v === "cli") {
    return v
  }
  return undefined
}

const mapProContextError = (err: unknown) => {
  if (err instanceof ProContextError) {
    return jsonResponse(
      {
        type: "error",
        error: {
          type: err.code,
          code: err.code,
          message: err.message
        }
      },
      err.status
    )
  }
  return mapAnyError(err)
}

export const ProContextRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const proContext = yield* ProContextService
    const teamProjects = yield* TeamProjectStore
    const interactions = yield* InteractionService

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(
        normalizeV1AuthHeaders(req.headers as Readonly<Record<string, string | undefined>>),
        req.method
      )

    return [
      declareRoute(ROUTE_SESSION_START_CONTEXT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const cwd = (url.searchParams.get("cwd") ?? "").trim() || undefined
          const repo = (url.searchParams.get("repo") ?? "").trim() || undefined
          const projectId = (url.searchParams.get("projectId") ?? "").trim() || undefined
          const query = (url.searchParams.get("q") ?? "").trim() || undefined
          const harness = parseHarnessParam(url.searchParams.get("harness"))
          const localSessionId = (url.searchParams.get("localSessionId") ?? "").trim() || undefined
          const hydrated = yield* buildSessionStartHydration(
            { proContext, teamProjects, interactions },
            {
              accountId: principal.accountId,
              ...(cwd ? { cwd } : {}),
              ...(repo ? { repo } : {}),
              ...(projectId ? { projectId } : {}),
              ...(query ? { query } : {}),
              ...(harness ? { harness } : {}),
              ...(localSessionId ? { localSessionId } : {})
            }
          )
          return yield* jsonResponse(hydrated, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_GET_SCOPED_MEMORY, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const scope = parseScopeParam(params["scope"])
          const rawScopeId = (params["scopeId"] ?? "").trim()
          const scopeId = scope === "user" && rawScopeId === "me" ? principal.accountId : rawScopeId
          if (!scope || !scopeId) {
            return yield* jsonError(400, "Valid scope (session|user|project|team) and scopeId required.")
          }
          const url = new URL(req.url, "http://localhost")
          const query = (url.searchParams.get("q") ?? "").trim() || undefined
          const out = yield* proContext.listScopedMemory(principal.accountId, scope, scopeId, query)
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_POST_SCOPED_MEMORY, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const scope = parseScopeParam(params["scope"])
          const rawScopeId = (params["scopeId"] ?? "").trim()
          const scopeId = scope === "user" && rawScopeId === "me" ? principal.accountId : rawScopeId
          if (!scope || !scopeId) {
            return yield* jsonError(400, "Valid scope (session|user|project|team) and scopeId required.")
          }
          const body = yield* decodeJsonBody(ScopedMemoryMutationRequestSchema, req)
          const out = yield* proContext.mutateScopedMemory(principal.accountId, scope, scopeId, body)
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_SELECT_PROJECT_CONTEXT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          if (!projectId) return yield* jsonError(400, "Missing project id.")
          const body = yield* decodeJsonBody(ContextSelectRequestSchema, req)
          const out = yield* proContext.selectProjectContext(principal.accountId, projectId, body)
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_INGEST_PROJECT_CONTEXT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          if (!projectId) return yield* jsonError(400, "Missing project id.")
          const body = yield* decodeJsonBody(IngestProjectContextRequestSchema, req)
          const out = yield* proContext.ingestProjectContext(principal.accountId, projectId, body)
          return yield* jsonResponse(out, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_V1_CREATE_MEMORY_STORE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(CreateMemoryStoreRequestSchema, req)
          const store = yield* proContext.createMemoryStore(principal.accountId, body)
          return yield* jsonResponse(store, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_V1_LIST_MEMORY_STORES, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const ownerScope = parseOwnerScope(url.searchParams.get("owner_scope"))
          const ownerId = (url.searchParams.get("owner_id") ?? "").trim() || undefined
          const includeArchived = url.searchParams.get("include_archived") === "true"
          const data = yield* proContext.listMemoryStores(principal.accountId, {
            ownerScope,
            ownerId,
            includeArchived
          })
          return yield* jsonResponse(
            { data, has_more: false, first_id: data[0]?.id ?? null, last_id: data[data.length - 1]?.id ?? null },
            200,
            { "cache-control": "no-store" }
          )
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_V1_GET_MEMORY_STORE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const store = yield* proContext.getMemoryStore(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(store, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_V1_ARCHIVE_MEMORY_STORE, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const store = yield* proContext.archiveMemoryStore(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(store, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_V1_WRITE_MEMORY_ENTRY, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(WriteMemoryEntryRequestSchema, req)
          const out = yield* proContext.writeMemoryEntry(
            principal.accountId,
            params["id"] ?? "",
            body
          )
          return yield* jsonResponse(out.memory, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_V1_LIST_MEMORY_ENTRIES, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const url = new URL(req.url, "http://localhost")
          const pathPrefix = (url.searchParams.get("path_prefix") ?? "").trim() || undefined
          const data = yield* proContext.listMemoryEntries(
            principal.accountId,
            params["id"] ?? "",
            pathPrefix
          )
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_V1_GET_MEMORY_ENTRY, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const entry = yield* proContext.getMemoryEntry(
            principal.accountId,
            params["id"] ?? "",
            params["mid"] ?? ""
          )
          return yield* jsonResponse(entry, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_V1_PATCH_MEMORY_ENTRY, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(PatchMemoryEntryRequestSchema, req)
          const out = yield* proContext.patchMemoryEntry(
            principal.accountId,
            params["id"] ?? "",
            params["mid"] ?? "",
            body
          )
          return yield* jsonResponse(out.memory, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_V1_DELETE_MEMORY_ENTRY, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const url = new URL(req.url, "http://localhost")
          const expectedSha =
            (url.searchParams.get("expected_content_sha256") ?? "").trim() || undefined
          const out = yield* proContext.deleteMemoryEntry(
            principal.accountId,
            params["id"] ?? "",
            params["mid"] ?? "",
            expectedSha
          )
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_V1_LIST_MEMORY_VERSIONS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const url = new URL(req.url, "http://localhost")
          const memoryId = (url.searchParams.get("memory_id") ?? "").trim() || undefined
          const data = yield* proContext.listMemoryVersions(
            principal.accountId,
            params["id"] ?? "",
            memoryId
          )
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_V1_GET_MEMORY_VERSION, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const ver = yield* proContext.getMemoryVersion(
            principal.accountId,
            params["id"] ?? "",
            params["vid"] ?? ""
          )
          return yield* jsonResponse(ver, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      ),

      declareRoute(ROUTE_V1_REDACT_MEMORY_VERSION, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const ver = yield* proContext.redactMemoryVersion(
            principal.accountId,
            params["id"] ?? "",
            params["vid"] ?? ""
          )
          return yield* jsonResponse(ver, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapProContextError))
      )
    ]
  })
)
