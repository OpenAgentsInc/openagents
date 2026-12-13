import { Effect, Schema } from "effect"
import { FetchHttpClient, HttpClient, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import {
  ConnectorAccessMode,
  ConnectorScope,
  ConnectorVisibility
} from "@openagentsinc/shared/scoped-connectors.ts"
import { Auth, AuthError } from "../Auth.ts"
import { TeamProjectStore } from "../TeamProjectStore.ts"
import { ScopedConnectorError } from "../connectors/ScopedConnectorStore.ts"
import {
  OpenApiAuthTypeSchema,
  type OpenApiConnectorSummary
} from "../connectors/openapi/OpenApiConnectorPersistence.ts"
import { OpenApiConnectorRegistry } from "../connectors/openapi/OpenApiConnectorRegistry.ts"
import { validateOutboundTargetUrl } from "../connectors/openapi/OpenApiExecutor.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

/**
 * Authenticated HTTP routes for Personal, Team, and Project Custom OpenAPI Connectors (#14681).
 */

const ROUTE_LIST_OPENAPI_CONNECTORS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/connectors/openapi",
  authScope: "authenticated",
  summary: "List non-secret summaries for persisted Custom OpenAPI connectors across Personal, Team, and Project scopes"
}

const ROUTE_CREATE_OPENAPI_CONNECTOR: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/connectors/openapi",
  authScope: "authenticated",
  summary: "Compile and persist a Custom OpenAPI connector with encrypted credentials and declarative placements"
}

const ROUTE_PATCH_OPENAPI_CONNECTOR: DeclaredRouteSpec = {
  method: "PATCH",
  path: "/api/connectors/openapi/:mountId",
  authScope: "authenticated",
  summary: "Update accessMode, enabled state, visibility, or displayName of a persisted Custom OpenAPI connector"
}

const ROUTE_DELETE_OPENAPI_CONNECTOR: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/connectors/openapi/:mountId",
  authScope: "authenticated",
  summary: "Delete a persisted Custom OpenAPI connector and wipe its encrypted credentials"
}

const CreateOpenApiBodySchema = Schema.Struct({
  scope: Schema.optional(ConnectorScope),
  scopeId: Schema.optional(Schema.String),
  alias: Schema.String,
  displayName: Schema.optional(Schema.String),
  visibility: Schema.optional(ConnectorVisibility),
  accessMode: Schema.optional(ConnectorAccessMode),
  specJson: Schema.optional(Schema.Unknown),
  specUrl: Schema.optional(Schema.String),
  baseUrl: Schema.optional(Schema.String),
  allowedHosts: Schema.optional(Schema.Array(Schema.String)),
  allowLoopback: Schema.optional(Schema.Boolean),
  authType: Schema.optional(OpenApiAuthTypeSchema),
  headerName: Schema.optional(Schema.String),
  queryParam: Schema.optional(Schema.String),
  token: Schema.optional(Schema.String),
  username: Schema.optional(Schema.String),
  password: Schema.optional(Schema.String)
})

const PatchOpenApiBodySchema = Schema.Struct({
  displayName: Schema.optional(Schema.String),
  visibility: Schema.optional(ConnectorVisibility),
  accessMode: Schema.optional(ConnectorAccessMode),
  enabled: Schema.optional(Schema.Boolean)
})

const MAX_SPEC_FETCH_BYTES = 1024 * 1024

const jsonResp = (data: unknown, status = 200) =>
  HttpServerResponse.json(data, {
    status,
    headers: { "cache-control": "no-store" }
  }).pipe(
    Effect.orElseSucceed(() => HttpServerResponse.text(JSON.stringify(data), { status }))
  )

const mapError = (err: unknown) => {
  if (err instanceof AuthError) return jsonResp({ error: err.message }, err.status)
  if (err instanceof ScopedConnectorError) {
    return jsonResp({ error: err.message, code: err.code }, err.status)
  }
  return jsonResp({ error: err instanceof Error ? err.message : String(err) }, 500)
}

const readJsonBody = <A>(
  req: HttpServerRequest.HttpServerRequest,
  schema: Schema.Codec<A, unknown, never, never>
): Effect.Effect<A, ScopedConnectorError> =>
  req.json.pipe(
    Effect.mapError(() => new ScopedConnectorError("Invalid JSON request body.", 400, "invalid_input")),
    Effect.flatMap((raw) =>
      Schema.decodeUnknownEffect(schema)(raw).pipe(
        Effect.mapError((err) => new ScopedConnectorError(`Validation error: ${String(err)}`, 400, "invalid_input"))
      )
    )
  )

const fetchSpecFromUrl = (
  specUrl: string,
  allowLoopback: boolean
): Effect.Effect<string, ScopedConnectorError> =>
  Effect.gen(function*() {
    const validated = yield* validateOutboundTargetUrl(specUrl, { allowLoopback }).pipe(
      Effect.mapError((err) => new ScopedConnectorError(err.message, err.status, "invalid_input"))
    )
    const client = yield* HttpClient.HttpClient
    const resOpt = yield* client.get(validated.toString()).pipe(
      Effect.mapError((err) =>
        new ScopedConnectorError(
          `Failed fetching OpenAPI spec URL: ${err instanceof Error ? err.message : String(err)}`,
          502,
          "upstream_error"
        )
      ),
      Effect.timeoutOption(15_000)
    )
    if (resOpt._tag === "None") {
      return yield* Effect.fail(new ScopedConnectorError("Timed out fetching OpenAPI spec URL.", 504, "upstream_error"))
    }
    const res = resOpt.value
    if (res.status >= 400) {
      return yield* Effect.fail(
        new ScopedConnectorError(`OpenAPI spec URL returned HTTP ${res.status}.`, 400, "invalid_input")
      )
    }
    const buf = yield* res.arrayBuffer.pipe(
      Effect.mapError((err) => new ScopedConnectorError(String(err), 502, "upstream_error"))
    )
    if (buf.byteLength > MAX_SPEC_FETCH_BYTES) {
      return yield* Effect.fail(
        new ScopedConnectorError("Fetched OpenAPI specification exceeds 1 MiB limit.", 400, "invalid_input")
      )
    }
    return new TextDecoder().decode(new Uint8Array(buf))
  }).pipe(Effect.provide(FetchHttpClient.layer))

export const OpenApiConnectorRoutes = HttpRouter.use((router) =>
  Effect.gen(function*() {
    const auth = yield* Auth
    const registry = yield* OpenApiConnectorRegistry
    const teamStoreOpt = yield* Effect.serviceOption(TeamProjectStore)

    const verifyScopeAccess = (
      accountId: string,
      scope: ConnectorScope,
      scopeId: string
    ): Effect.Effect<void, ScopedConnectorError> =>
      Effect.gen(function*() {
        if (scope === "account") {
          if (scopeId !== accountId) {
            return yield* Effect.fail(new ScopedConnectorError("Forbidden account scope.", 403, "forbidden"))
          }
          return
        }
        if (teamStoreOpt._tag !== "Some") return
        if (scope === "team") {
          const team = yield* teamStoreOpt.value
            .getTeam(accountId, scopeId)
            .pipe(Effect.mapError((e) => new ScopedConnectorError(e.message, 403, "forbidden")))
          if (!team) {
            return yield* Effect.fail(new ScopedConnectorError("Team not found or access denied.", 403, "forbidden"))
          }
          return
        }
        const project = yield* teamStoreOpt.value
          .getProject(accountId, scopeId)
          .pipe(Effect.mapError((e) => new ScopedConnectorError(e.message, 403, "forbidden")))
        if (!project) {
          return yield* Effect.fail(new ScopedConnectorError("Project not found or access denied.", 403, "forbidden"))
        }
      })

    yield* router.addAll([
      declareRoute(ROUTE_LIST_OPENAPI_CONNECTORS, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const u = new URL(req.url, "http://localhost")
          const teamId = u.searchParams.get("teamId")?.trim() || undefined
          const projectId = u.searchParams.get("projectId")?.trim() || undefined

          if (teamId) yield* verifyScopeAccess(principal.accountId, "team", teamId)
          if (projectId) yield* verifyScopeAccess(principal.accountId, "project", projectId)

          const personal = yield* registry.listPersistedConnectors({
            callerAccountId: principal.accountId,
            targetScope: "account",
            targetId: principal.accountId
          })
          const team = teamId
            ? yield* registry.listPersistedConnectors({
                callerAccountId: principal.accountId,
                targetScope: "team",
                targetId: teamId
              })
            : ([] as ReadonlyArray<OpenApiConnectorSummary>)
          const project = projectId
            ? yield* registry.listPersistedConnectors({
                callerAccountId: principal.accountId,
                targetScope: "project",
                targetId: projectId
              })
            : ([] as ReadonlyArray<OpenApiConnectorSummary>)

          return yield* jsonResp({
            connectors: [...personal, ...team, ...project],
            personal,
            team,
            project
          })
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_CREATE_OPENAPI_CONNECTOR, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const body = yield* readJsonBody(req, CreateOpenApiBodySchema)
          const scope: ConnectorScope = body.scope ?? "account"
          const scopeId =
            scope === "account"
              ? principal.accountId
              : (body.scopeId ?? "").trim()
          if (scopeId.length === 0) {
            return yield* Effect.fail(
              new ScopedConnectorError(`scopeId is required for scope '${scope}'.`, 400, "invalid_input")
            )
          }
          yield* verifyScopeAccess(principal.accountId, scope, scopeId)

          let document: unknown = body.specJson
          if (document === undefined && body.specUrl && body.specUrl.trim().length > 0) {
            document = yield* fetchSpecFromUrl(body.specUrl.trim(), body.allowLoopback === true)
          }
          if (document === undefined) {
            return yield* Effect.fail(
              new ScopedConnectorError("Provide either specJson or specUrl.", 400, "invalid_input")
            )
          }

          const created = yield* registry.createPersistedConnector({
            callerAccountId: principal.accountId,
            targetScope: scope,
            targetId: scopeId,
            alias: body.alias,
            ...(body.displayName ? { displayName: body.displayName } : {}),
            ...(body.visibility ? { visibility: body.visibility } : {}),
            ...(body.accessMode ? { accessMode: body.accessMode } : {}),
            document,
            ...(body.baseUrl ? { baseUrl: body.baseUrl } : {}),
            ...(body.allowedHosts ? { allowedHosts: body.allowedHosts } : {}),
            allowLoopback: body.allowLoopback === true,
            authType: body.authType ?? "none",
            ...(body.headerName ? { headerName: body.headerName } : {}),
            ...(body.queryParam ? { queryParam: body.queryParam } : {}),
            ...(body.token ? { token: body.token } : {}),
            ...(body.username ? { username: body.username } : {}),
            ...(body.password ? { password: body.password } : {})
          })
          return yield* jsonResp({ connector: created }, 201)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_PATCH_OPENAPI_CONNECTOR, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const mountId = decodeURIComponent((params["mountId"] ?? "").trim())
          const existing = yield* registry.getPersistedConnector(mountId)
          if (!existing) {
            return yield* Effect.fail(new ScopedConnectorError("OpenAPI connector not found.", 404, "not_found"))
          }
          yield* verifyScopeAccess(principal.accountId, existing.targetScope, existing.targetId)
          const body = yield* readJsonBody(req, PatchOpenApiBodySchema)
          const updated = yield* registry.patchPersistedConnector(principal.accountId, mountId, body)
          return yield* jsonResp({ connector: updated }, 200)
        }).pipe(Effect.catch(mapError))
      ),

      declareRoute(ROUTE_DELETE_OPENAPI_CONNECTOR, (req) =>
        Effect.gen(function*() {
          const principal = yield* auth.resolveHeaders(req.headers, req.method, req.url)
          const params = yield* HttpRouter.params
          const mountId = decodeURIComponent((params["mountId"] ?? "").trim())
          const existing = yield* registry.getPersistedConnector(mountId)
          if (!existing) {
            return yield* jsonResp({ deleted: false }, 200)
          }
          yield* verifyScopeAccess(principal.accountId, existing.targetScope, existing.targetId)
          const res = yield* registry.deletePersistedConnector(principal.accountId, mountId)
          return yield* jsonResp(res, 200)
        }).pipe(Effect.catch(mapError))
      )
    ])
  })
)
