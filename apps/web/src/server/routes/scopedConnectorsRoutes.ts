import { Effect, Schema } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  CompleteScopedOAuthUrlRequest,
  isScopedOAuthProviderKind,
  PatchConnectorMountRequest,
  RegisterServiceAccountRequest,
  SCOPED_OAUTH_PROVIDERS,
  SetProjectConnectorOverrideRequest,
  StartScopedOAuthRequest,
  UpsertConnectorMountRequest,
  type ConnectorScope
} from "@openagentsinc/shared/scoped-connectors.ts"
import { Auth, AuthError } from "../Auth.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import {
  ScopedConnectorError,
  ScopedConnectorService
} from "../connectors/ScopedConnectorService.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const ROUTE_LIST_OAUTH_CONNECTIONS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/oauth-connections",
  authScope: "authenticated",
  summary: "List non-secret metadata for scoped third-party OAuth connections (account/team/project)"
}

const ROUTE_START_OAUTH_CONNECTION: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/oauth-connections/:provider/start",
  authScope: "authenticated",
  summary: "Start OAuth 2.1 + PKCE S256 flow for a scoped third-party provider (e.g. google_drive)"
}

const ROUTE_REGISTER_SERVICE_ACCOUNT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/oauth-connections/:provider/service-account",
  authScope: "authenticated",
  summary: "Register a Google Service Account credential programmatically for headless team/project Drive access"
}

const ROUTE_OAUTH_CALLBACK_GET: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/oauth-connections/callback",
  authScope: "public",
  summary: "OAuth 2.1 callback endpoint validating single-use PKCE state, encrypting tokens in Convex, and redirecting back to Web/Desktop/Mobile"
}

const ROUTE_OAUTH_COMPLETE_URL: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/oauth-connections/complete-url",
  authScope: "authenticated",
  summary: "Complete a scoped OAuth flow from a callback URL (CLI/Desktop/Mobile fallback)"
}

const ROUTE_REVOKE_OAUTH_CONNECTION: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/oauth-connections/:connectionId",
  authScope: "authenticated",
  summary: "Revoke an OAuth connection, wipe encrypted ciphertext, and disable all dependent mounts"
}

const ROUTE_BROWSE_OAUTH_RESOURCES: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/oauth-connections/:connectionId/browse",
  authScope: "authenticated",
  summary: "Browse folders/Shared Drives/resources on a connected OAuth account for the ResourcePickerModal"
}

const ROUTE_LIST_SCOPE_CONNECTORS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/scopes/:scope/:scopeId/connectors",
  authScope: "authenticated",
  summary: "List connector mounts attached directly to an account, team, or project"
}

const ROUTE_UPSERT_SCOPE_CONNECTOR: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/scopes/:scope/:scopeId/connectors",
  authScope: "authenticated",
  summary: "Create or update a scoped connector mount (e.g. mount a Google Drive folder to a team or project)"
}

const ROUTE_PATCH_SCOPE_CONNECTOR: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/scopes/:scope/:scopeId/connectors/:mountId",
  authScope: "authenticated",
  summary: "Update visibility, accessMode, enabled state, or resource filter on a scoped connector mount"
}

const ROUTE_DELETE_SCOPE_CONNECTOR: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/scopes/:scope/:scopeId/connectors/:mountId",
  authScope: "authenticated",
  summary: "Unmount a scoped connector from an account, team, or project"
}

const ROUTE_SET_PROJECT_OVERRIDE: DeclaredRouteSpec = {
  method: "PUT",
  path: "/api/projects/:id/connector-overrides/:teamMountId",
  authScope: "authenticated",
  summary: "Enable or disable an inherited team connector mount for a single project"
}

const ROUTE_GET_EFFECTIVE_PROJECT_CONNECTORS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/projects/:id/effective-connectors",
  authScope: "authenticated",
  summary: "Resolve effective connectors for a project (Project + inherited Team + caller Personal mounts)"
}

const ROUTE_SYNC_CONNECTOR_MOUNT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/connector-mounts/:mountId/sync",
  authScope: "authenticated",
  summary: "Trigger immediate incremental Google Drive sync for a connector mount"
}

const ROUTE_LIST_MOUNT_FILES: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/connector-mounts/:mountId/files",
  authScope: "authenticated",
  summary: "List live or synced files inside a jailed Google Drive mount"
}

const ROUTE_READ_MOUNT_FILE: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/connector-mounts/:mountId/files/:fileId",
  authScope: "authenticated",
  summary: "Read or export a file inside a jailed Google Drive mount"
}

const ROUTE_WRITE_MOUNT_FILE: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/connector-mounts/:mountId/files",
  authScope: "authenticated",
  summary: "Create or update a file inside a read-write jailed Google Drive mount"
}

const ROUTE_TRASH_MOUNT_FILE: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/connector-mounts/:mountId/files/:fileId",
  authScope: "authenticated",
  summary: "Move a file inside a read-write jailed Google Drive mount to Google Drive Trash"
}

export const SCOPED_CONNECTORS_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST_OAUTH_CONNECTIONS,
  ROUTE_START_OAUTH_CONNECTION,
  ROUTE_REGISTER_SERVICE_ACCOUNT,
  ROUTE_OAUTH_CALLBACK_GET,
  ROUTE_OAUTH_COMPLETE_URL,
  ROUTE_REVOKE_OAUTH_CONNECTION,
  ROUTE_BROWSE_OAUTH_RESOURCES,
  ROUTE_LIST_SCOPE_CONNECTORS,
  ROUTE_UPSERT_SCOPE_CONNECTOR,
  ROUTE_PATCH_SCOPE_CONNECTOR,
  ROUTE_DELETE_SCOPE_CONNECTOR,
  ROUTE_SET_PROJECT_OVERRIDE,
  ROUTE_GET_EFFECTIVE_PROJECT_CONNECTORS,
  ROUTE_SYNC_CONNECTOR_MOUNT,
  ROUTE_LIST_MOUNT_FILES,
  ROUTE_READ_MOUNT_FILE,
  ROUTE_WRITE_MOUNT_FILE,
  ROUTE_TRASH_MOUNT_FILE
]

const jsonResponse = (
  body: unknown,
  status = 200
): Effect.Effect<HttpServerResponse.HttpServerResponse> =>
  HttpServerResponse.json(body, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(Effect.orDie)

const mapError = (err: unknown): Effect.Effect<HttpServerResponse.HttpServerResponse> => {
  if (err instanceof AuthError) {
    return jsonResponse({ error: err.message, code: "unauthenticated" }, err.status)
  }
  if (err instanceof ScopedConnectorError) {
    return jsonResponse({ error: err.message, code: err.code }, err.status)
  }
  return jsonResponse({ error: "Internal scoped connector error.", code: "upstream_error" }, 500)
}

const readJsonBody = <S extends Schema.Top & { readonly DecodingServices: never }>(
  req: HttpServerRequest.HttpServerRequest,
  schema: S,
  allowEmpty = false
): Effect.Effect<S["Type"], ScopedConnectorError> =>
  req.text.pipe(
    Effect.mapError(() => new ScopedConnectorError("Invalid JSON request body.", 400, "invalid_input")),
    Effect.flatMap((text) => {
      const trimmed = text.trim()
      let raw: unknown
      if (trimmed.length === 0 && allowEmpty) {
        raw = {}
      } else {
        try {
          raw = JSON.parse(trimmed) as unknown
        } catch {
          return Effect.fail(new ScopedConnectorError("Invalid JSON request body.", 400, "invalid_input"))
        }
      }
      return Schema.decodeUnknownEffect(schema)(raw).pipe(
        Effect.mapError(
          (err) => new ScopedConnectorError(`Invalid request payload: ${String(err)}`, 400, "invalid_input")
        )
      )
    })
  )

const parseScope = (raw: string): Effect.Effect<ConnectorScope, ScopedConnectorError> => {
  const s = raw.trim().toLowerCase()
  if (s === "account" || s === "team" || s === "project") return Effect.succeed(s)
  return Effect.fail(
    new ScopedConnectorError(`Invalid scope "${raw}". Expected account, team, or project.`, 400, "invalid_input")
  )
}

const resolveOriginFromRequest = (req: HttpServerRequest.HttpServerRequest): string => {
  const forwardedProto = req.headers["x-forwarded-proto"]?.split(",")[0]?.trim()
  const host = (req.headers["x-forwarded-host"] ?? req.headers["host"] ?? "").split(",")[0]?.trim()
  if (host) {
    const proto = forwardedProto || (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https")
    return `${proto}://${host}`
  }
  return (process.env["OA_PUBLIC_ORIGIN"] ?? "https://openagents.com").trim().replace(/\/+$/, "")
}

const WriteMountFileBody = Schema.Struct({
  parentFolderId: Schema.optional(Schema.String),
  fileId: Schema.optional(Schema.String),
  name: Schema.String,
  content: Schema.String,
  mimeType: Schema.optional(Schema.String),
  expectedModifiedTime: Schema.optional(Schema.String)
})

export const ScopedConnectorsRoutes = HttpRouter.use((router) =>
  Effect.gen(function*() {
    const auth = yield* Auth
    const connectors = yield* ScopedConnectorService
    const teamProjectStore = yield* TeamProjectStore

    const verifyScopeAccess = (
      accountId: string,
      scope: ConnectorScope,
      scopeId: string,
      requireAdminForPublic = false
    ): Effect.Effect<void, ScopedConnectorError> =>
      Effect.gen(function*() {
        if (scope === "account") {
          if (scopeId !== accountId) {
            return yield* Effect.fail(
              new ScopedConnectorError("Cannot access another user's personal connectors.", 403, "forbidden")
            )
          }
          return
        }
        if (scope === "team") {
          const details = yield* teamProjectStore
            .getTeam(accountId, scopeId)
            .pipe(Effect.catch(() => Effect.succeed(null)))
          if (!details) {
            return yield* Effect.fail(
              new ScopedConnectorError("Team not found or you are not a member.", 403, "forbidden")
            )
          }
          if (requireAdminForPublic) {
            const role = details.team.role
            if (role !== "owner" && role !== "admin") {
              return yield* Effect.fail(
                new ScopedConnectorError(
                  "Only team owners or admins may configure public team connector mounts.",
                  403,
                  "forbidden"
                )
              )
            }
          }
          return
        }
        const project = yield* teamProjectStore
          .getProject(accountId, scopeId)
          .pipe(Effect.catch(() => Effect.succeed(null)))
        if (!project) {
          return yield* Effect.fail(
            new ScopedConnectorError("Project not found or access denied.", 403, "forbidden")
          )
        }
      })

    yield* router.addAll([
      declareRoute(ROUTE_LIST_OAUTH_CONNECTIONS, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const url = new URL(req.url, "http://localhost")
          const ownerScopeRaw = url.searchParams.get("ownerScope") ?? "account"
          const ownerScope = yield* parseScope(ownerScopeRaw)
          const ownerId = (url.searchParams.get("ownerId") ?? principal.accountId).trim()
          yield* verifyScopeAccess(principal.accountId, ownerScope, ownerId)
          const connections = yield* connectors.listConnections(ownerScope, ownerId)
          return yield* jsonResponse({
            connections,
            providers: Object.values(SCOPED_OAUTH_PROVIDERS),
            checkedAtMs: Date.now()
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_START_OAUTH_CONNECTION, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const providerRaw = decodeURIComponent((params["provider"] ?? "").trim()).toLowerCase()
          if (!isScopedOAuthProviderKind(providerRaw)) {
            return yield* Effect.fail(
              new ScopedConnectorError(`Unsupported provider "${providerRaw}".`, 400, "invalid_provider")
            )
          }
          const body = yield* readJsonBody(req, StartScopedOAuthRequest, true)
          const ownerScope = body.ownerScope ?? "account"
          const ownerId = (body.ownerId ?? principal.accountId).trim()
          yield* verifyScopeAccess(principal.accountId, ownerScope, ownerId)
          const started = yield* connectors.startOAuth(principal.accountId, providerRaw, {
            ...body,
            ownerScope,
            ownerId,
            publicOrigin: resolveOriginFromRequest(req)
          })
          return yield* jsonResponse(started, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_REGISTER_SERVICE_ACCOUNT, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const providerRaw = decodeURIComponent((params["provider"] ?? "").trim()).toLowerCase()
          if (!isScopedOAuthProviderKind(providerRaw)) {
            return yield* Effect.fail(
              new ScopedConnectorError(`Unsupported provider "${providerRaw}".`, 400, "invalid_provider")
            )
          }
          const body = yield* readJsonBody(req, RegisterServiceAccountRequest)
          yield* verifyScopeAccess(principal.accountId, body.ownerScope, body.ownerId)
          const connection = yield* connectors.registerServiceAccount(
            principal.accountId,
            providerRaw,
            body
          )
          return yield* jsonResponse({ connection }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_OAUTH_CALLBACK_GET, (req) =>
        Effect.gen(function*() {
          const url = new URL(req.url, "http://localhost")
          const oauthErr = url.searchParams.get("error")
          if (oauthErr) {
            return yield* jsonResponse(
              {
                error: url.searchParams.get("error_description") || oauthErr,
                code: "oauth_exchange_failed"
              },
              400
            )
          }
          const state = url.searchParams.get("state") ?? ""
          const code = url.searchParams.get("code") ?? ""
          const completed = yield* connectors.completeOAuth({ state, code })
          const returnTo = completed.returnTo?.trim()
          if (returnTo && (returnTo.startsWith("/") || returnTo.startsWith("openagents://"))) {
            const sep = returnTo.includes("?") ? "&" : "?"
            const target = `${returnTo}${sep}connected_connection=${encodeURIComponent(completed.connection.connectionId)}&connected_provider=${encodeURIComponent(completed.connection.provider)}`
            return HttpServerResponse.empty({
              status: 302,
              headers: { location: target, "cache-control": "no-store" }
            })
          }
          return yield* jsonResponse({ ok: true, connection: completed.connection }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_OAUTH_COMPLETE_URL, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const body = yield* readJsonBody(req, CompleteScopedOAuthUrlRequest)
          const completed = yield* connectors.completeOAuthUrl(principal.accountId, body.callbackUrl)
          return yield* jsonResponse({ ok: true, connection: completed.connection }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_REVOKE_OAUTH_CONNECTION, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const connectionId = decodeURIComponent((params["connectionId"] ?? "").trim())
          const existing = yield* connectors.getConnection(connectionId)
          if (existing) {
            yield* verifyScopeAccess(principal.accountId, existing.ownerScope, existing.ownerId)
          }
          const res = yield* connectors.revokeConnection(principal.accountId, connectionId)
          return yield* jsonResponse(res, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_BROWSE_OAUTH_RESOURCES, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const connectionId = decodeURIComponent((params["connectionId"] ?? "").trim())
          const url = new URL(req.url, "http://localhost")
          const parentId = url.searchParams.get("parentId") ?? undefined
          const driveId = url.searchParams.get("driveId") ?? undefined
          const query = url.searchParams.get("q") ?? undefined
          const limitRaw = url.searchParams.get("limit")
          const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined
          const items = yield* connectors.browseResources(principal.accountId, connectionId, {
            ...(parentId ? { parentId } : {}),
            ...(driveId ? { driveId } : {}),
            ...(query ? { query } : {}),
            ...(limit !== undefined && Number.isFinite(limit) ? { limit } : {})
          })
          return yield* jsonResponse({ items }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_LIST_SCOPE_CONNECTORS, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const scope = yield* parseScope(params["scope"] ?? "")
          const scopeId = decodeURIComponent((params["scopeId"] ?? "").trim())
          yield* verifyScopeAccess(principal.accountId, scope, scopeId)
          const mounts = yield* connectors.listMounts(scope, scopeId)
          return yield* jsonResponse({ scope, scopeId, mounts }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_UPSERT_SCOPE_CONNECTOR, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const scope = yield* parseScope(params["scope"] ?? "")
          const scopeId = decodeURIComponent((params["scopeId"] ?? "").trim())
          const body = yield* readJsonBody(req, UpsertConnectorMountRequest)
          yield* verifyScopeAccess(
            principal.accountId,
            scope,
            scopeId,
            body.visibility === "public"
          )
          const mount = yield* connectors.upsertMount(principal.accountId, scope, scopeId, body)
          return yield* jsonResponse({ mount }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_PATCH_SCOPE_CONNECTOR, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const scope = yield* parseScope(params["scope"] ?? "")
          const scopeId = decodeURIComponent((params["scopeId"] ?? "").trim())
          const mountId = decodeURIComponent((params["mountId"] ?? "").trim())
          const body = yield* readJsonBody(req, PatchConnectorMountRequest)
          yield* verifyScopeAccess(
            principal.accountId,
            scope,
            scopeId,
            body.visibility === "public"
          )
          const mount = yield* connectors.patchMount(principal.accountId, mountId, body)
          return yield* jsonResponse({ mount }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_DELETE_SCOPE_CONNECTOR, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const scope = yield* parseScope(params["scope"] ?? "")
          const scopeId = decodeURIComponent((params["scopeId"] ?? "").trim())
          const mountId = decodeURIComponent((params["mountId"] ?? "").trim())
          yield* verifyScopeAccess(principal.accountId, scope, scopeId)
          const res = yield* connectors.deleteMount(principal.accountId, mountId)
          return yield* jsonResponse(res, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_SET_PROJECT_OVERRIDE, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const projectId = decodeURIComponent((params["id"] ?? "").trim())
          const teamMountId = decodeURIComponent((params["teamMountId"] ?? "").trim())
          yield* verifyScopeAccess(principal.accountId, "project", projectId)
          const body = yield* readJsonBody(req, SetProjectConnectorOverrideRequest)
          const override = yield* connectors.setProjectOverride(
            principal.accountId,
            projectId,
            teamMountId,
            body.enabled
          )
          return yield* jsonResponse({ override }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_GET_EFFECTIVE_PROJECT_CONNECTORS, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const projectId = decodeURIComponent((params["id"] ?? "").trim())
          const project = yield* teamProjectStore
            .getProject(principal.accountId, projectId)
            .pipe(Effect.catch(() => Effect.succeed(null)))
          if (!project) {
            return yield* Effect.fail(
              new ScopedConnectorError("Project not found or access denied.", 404, "not_found")
            )
          }
          let teamName: string | undefined = undefined
          if (project.teamId) {
            const teamDetails = yield* teamProjectStore
              .getTeam(principal.accountId, project.teamId)
              .pipe(Effect.catch(() => Effect.succeed(null)))
            if (teamDetails) teamName = teamDetails.team.name
          }
          const resolved = yield* connectors.resolveEffectiveProjectConnectors({
            callerAccountId: principal.accountId,
            projectId: project.id,
            teamId: project.teamId ?? null,
            ...(teamName ? { teamName } : {}),
            isTeamMember: true
          })
          return yield* jsonResponse(resolved, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_SYNC_CONNECTOR_MOUNT, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const mountId = decodeURIComponent((params["mountId"] ?? "").trim())
          const mount = yield* connectors.getMount(mountId)
          if (!mount) {
            return yield* Effect.fail(new ScopedConnectorError("Mount not found.", 404, "not_found"))
          }
          yield* verifyScopeAccess(principal.accountId, mount.targetScope, mount.targetId)
          const summary = yield* connectors.driveSyncNow(principal.accountId, mountId)
          return yield* jsonResponse({ summary }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_LIST_MOUNT_FILES, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const mountId = decodeURIComponent((params["mountId"] ?? "").trim())
          const mount = yield* connectors.getMount(mountId)
          if (!mount) {
            return yield* Effect.fail(new ScopedConnectorError("Mount not found.", 404, "not_found"))
          }
          yield* verifyScopeAccess(principal.accountId, mount.targetScope, mount.targetId)
          const url = new URL(req.url, "http://localhost")
          const mode = url.searchParams.get("mode") ?? "live"
          if (mode === "synced") {
            const files = yield* connectors.listSyncedFiles(mountId)
            return yield* jsonResponse({ mountId, mode: "synced", files }, 200)
          }
          const query = url.searchParams.get("q")
          if (query && query.trim().length > 0) {
            const files = yield* connectors.driveSearchFiles(principal.accountId, mountId, {
              query: query.trim()
            })
            return yield* jsonResponse({ mountId, mode: "search", files }, 200)
          }
          const folderId = url.searchParams.get("folderId") ?? undefined
          const pageToken = url.searchParams.get("pageToken") ?? undefined
          const res = yield* connectors.driveListFiles(principal.accountId, mountId, {
            ...(folderId ? { folderId } : {}),
            ...(pageToken ? { pageToken } : {})
          })
          return yield* jsonResponse({ mountId, mode: "live", ...res }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_READ_MOUNT_FILE, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const mountId = decodeURIComponent((params["mountId"] ?? "").trim())
          const fileId = decodeURIComponent((params["fileId"] ?? "").trim())
          const mount = yield* connectors.getMount(mountId)
          if (!mount) {
            return yield* Effect.fail(new ScopedConnectorError("Mount not found.", 404, "not_found"))
          }
          yield* verifyScopeAccess(principal.accountId, mount.targetScope, mount.targetId)
          const url = new URL(req.url, "http://localhost")
          const exportFormat = url.searchParams.get("exportFormat") ?? undefined
          const pages = url.searchParams.get("pages") ?? undefined
          const includeRawBase64 = url.searchParams.get("includeRawBase64") === "true"
          const result = yield* connectors.driveReadFile(principal.accountId, mountId, fileId, {
            ...(exportFormat ? { exportFormat } : {}),
            ...(pages ? { pages } : {}),
            ...(includeRawBase64 ? { includeRawBase64: true } : {})
          })
          return yield* jsonResponse(result, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_WRITE_MOUNT_FILE, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const mountId = decodeURIComponent((params["mountId"] ?? "").trim())
          const mount = yield* connectors.getMount(mountId)
          if (!mount) {
            return yield* Effect.fail(new ScopedConnectorError("Mount not found.", 404, "not_found"))
          }
          yield* verifyScopeAccess(principal.accountId, mount.targetScope, mount.targetId)
          const body = yield* readJsonBody(req, WriteMountFileBody)
          const file = yield* connectors.driveCreateOrUpdateFile(principal.accountId, mountId, body)
          return yield* jsonResponse({ file }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_TRASH_MOUNT_FILE, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const mountId = decodeURIComponent((params["mountId"] ?? "").trim())
          const fileId = decodeURIComponent((params["fileId"] ?? "").trim())
          const mount = yield* connectors.getMount(mountId)
          if (!mount) {
            return yield* Effect.fail(new ScopedConnectorError("Mount not found.", 404, "not_found"))
          }
          yield* verifyScopeAccess(principal.accountId, mount.targetScope, mount.targetId)
          const res = yield* connectors.driveTrashFile(principal.accountId, mountId, fileId)
          return yield* jsonResponse(res, 200)
        }).pipe(Effect.catch(mapError))
      )
    ])
  })
)
