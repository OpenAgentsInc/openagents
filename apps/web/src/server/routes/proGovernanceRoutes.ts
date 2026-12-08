// Firm reason: 1 (Modular HTTP routes for Wave 3 Scoped Capabilities, Grants, DisclosurePolicy, /api/projects/:id/acp, and /v1/vaults).
import { Effect, Schema } from "effect"
import { HttpRouter, type HttpServerRequest } from "effect/http"
import type { ProResourceOwnerScope } from "@openagentsinc/shared/pro-context.ts"
import {
  AcpConsultRequestSchema,
  CreateVaultRequestSchema,
  InvokeScopedCapabilityRequestSchema,
  IssueScopedGrantRequestSchema,
  PutDisclosurePolicyRequestSchema,
  UpsertScopedCapabilityRequestSchema,
  UpsertVaultCredentialRequestSchema
} from "@openagentsinc/shared/pro-governance.ts"
import { Auth } from "../Auth.ts"
import {
  decodeJsonBody,
  jsonError,
  jsonResponse,
  mapAnyError
} from "../http/apiRouteHelpers.ts"
import { ProGovernanceError, ProGovernanceService } from "../ProGovernanceService.ts"
import { normalizeV1AuthHeaders } from "./proContextRoutes.ts"
import { declareRoute, type DeclaredRouteSpec } from "./routeAuth.ts"

const UpdateVaultPatchSchema = Schema.Struct({
  name: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String))
})

const ROUTE_LIST_SCOPED_CAPABILITIES: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/scopes/:scope/:scopeId/capabilities",
  authScope: "authenticated",
  summary: "List scoped capabilities (account | project | team)"
}
const ROUTE_UPSERT_SCOPED_CAPABILITY: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/scopes/:scope/:scopeId/capabilities",
  authScope: "authenticated",
  summary: "Publish or update a role-scoped capability view or gated operational action"
}
const ROUTE_INVOKE_SCOPED_CAPABILITY: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/scopes/:scope/:scopeId/capabilities/:capabilityId/invoke",
  authScope: "authenticated",
  summary: "Invoke a scoped capability under active grant, DisclosurePolicy PII redaction, and write approval gate"
}
const ROUTE_LIST_SCOPED_GRANTS: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/scopes/:scope/:scopeId/grants",
  authScope: "authenticated",
  summary: "List separated-authority CapabilityGrants for a scope"
}
const ROUTE_ISSUE_SCOPED_GRANT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/scopes/:scope/:scopeId/grants",
  authScope: "authenticated",
  summary: "Issue a bounded CapabilityGrant on a scope"
}
const ROUTE_REVOKE_SCOPED_GRANT: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/api/scopes/:scope/:scopeId/grants/:grantId",
  authScope: "authenticated",
  summary: "Revoke a scoped CapabilityGrant"
}
const ROUTE_GET_DISCLOSURE_POLICY: DeclaredRouteSpec = {
  method: "GET",
  path: "/api/scopes/:scope/:scopeId/disclosure-policy",
  authScope: "authenticated",
  summary: "Read active DisclosurePolicy (redactedFields + observerGrants) for a scope"
}
const ROUTE_PUT_DISCLOSURE_POLICY: DeclaredRouteSpec = {
  method: "PUT",
  path: "/api/scopes/:scope/:scopeId/disclosure-policy",
  authScope: "authenticated",
  summary: "Update DisclosurePolicy (redactedFields + observerGrants + signoff policy) for a scope"
}
const ROUTE_PROJECT_ACP_CONSULT: DeclaredRouteSpec = {
  method: "POST",
  path: "/api/projects/:id/acp",
  authScope: "team_member",
  summary: "Consult a teammate's authorized agent context over ACP with DisclosurePolicy & signoff gating"
}
const ROUTE_V1_CREATE_VAULT: DeclaredRouteSpec = {
  method: "POST",
  path: "/v1/vaults",
  authScope: "authenticated",
  summary: "Create an encrypted /v1/vaults container (vlt_)"
}
const ROUTE_V1_LIST_VAULTS: DeclaredRouteSpec = {
  method: "GET",
  path: "/v1/vaults",
  authScope: "authenticated",
  summary: "List authorized /v1/vaults metadata"
}
const ROUTE_V1_GET_VAULT: DeclaredRouteSpec = {
  method: "GET",
  path: "/v1/vaults/:id",
  authScope: "authenticated",
  summary: "Retrieve a /v1/vaults container metadata"
}
const ROUTE_V1_UPDATE_VAULT: DeclaredRouteSpec = {
  method: "POST",
  path: "/v1/vaults/:id",
  authScope: "authenticated",
  summary: "Update /v1/vaults metadata"
}
const ROUTE_V1_DELETE_VAULT: DeclaredRouteSpec = {
  method: "DELETE",
  path: "/v1/vaults/:id",
  authScope: "authenticated",
  summary: "Archive and disable a /v1/vaults container"
}
const ROUTE_V1_ARCHIVE_VAULT: DeclaredRouteSpec = {
  method: "POST",
  path: "/v1/vaults/:id/archive",
  authScope: "authenticated",
  summary: "Archive a /v1/vaults container"
}
const ROUTE_V1_CREATE_VAULT_CREDENTIAL: DeclaredRouteSpec = {
  method: "POST",
  path: "/v1/vaults/:id/credentials",
  authScope: "authenticated",
  summary: "Store an AES-256-GCM encrypted write-only credential inside a vault (vcrd_)"
}
const ROUTE_V1_LIST_VAULT_CREDENTIALS: DeclaredRouteSpec = {
  method: "GET",
  path: "/v1/vaults/:id/credentials",
  authScope: "authenticated",
  summary: "List public metadata for credentials in a vault (secrets never returned)"
}
const ROUTE_V1_GET_VAULT_CREDENTIAL: DeclaredRouteSpec = {
  method: "GET",
  path: "/v1/vaults/:id/credentials/:cid",
  authScope: "authenticated",
  summary: "Get public metadata for a single vault credential"
}
const ROUTE_V1_UPDATE_VAULT_CREDENTIAL: DeclaredRouteSpec = {
  method: "POST",
  path: "/v1/vaults/:id/credentials/:cid",
  authScope: "authenticated",
  summary: "Rotate or update a vault credential"
}
const ROUTE_V1_ARCHIVE_VAULT_CREDENTIAL: DeclaredRouteSpec = {
  method: "POST",
  path: "/v1/vaults/:id/credentials/:cid/archive",
  authScope: "authenticated",
  summary: "Archive a vault credential"
}
const ROUTE_V1_VALIDATE_VAULT_CREDENTIAL: DeclaredRouteSpec = {
  method: "POST",
  path: "/v1/vaults/:id/credentials/:cid/mcp_oauth_validate",
  authScope: "authenticated",
  summary: "Validate credential active status and expiry without exposing secret material"
}

export const PRO_GOVERNANCE_ROUTE_SPECS: ReadonlyArray<DeclaredRouteSpec> = [
  ROUTE_LIST_SCOPED_CAPABILITIES,
  ROUTE_UPSERT_SCOPED_CAPABILITY,
  ROUTE_INVOKE_SCOPED_CAPABILITY,
  ROUTE_LIST_SCOPED_GRANTS,
  ROUTE_ISSUE_SCOPED_GRANT,
  ROUTE_REVOKE_SCOPED_GRANT,
  ROUTE_GET_DISCLOSURE_POLICY,
  ROUTE_PUT_DISCLOSURE_POLICY,
  ROUTE_PROJECT_ACP_CONSULT,
  ROUTE_V1_CREATE_VAULT,
  ROUTE_V1_LIST_VAULTS,
  ROUTE_V1_GET_VAULT,
  ROUTE_V1_UPDATE_VAULT,
  ROUTE_V1_DELETE_VAULT,
  ROUTE_V1_ARCHIVE_VAULT,
  ROUTE_V1_CREATE_VAULT_CREDENTIAL,
  ROUTE_V1_LIST_VAULT_CREDENTIALS,
  ROUTE_V1_GET_VAULT_CREDENTIAL,
  ROUTE_V1_UPDATE_VAULT_CREDENTIAL,
  ROUTE_V1_ARCHIVE_VAULT_CREDENTIAL,
  ROUTE_V1_VALIDATE_VAULT_CREDENTIAL
]

const parseOwnerScopeParam = (raw: string | undefined): ProResourceOwnerScope | null => {
  const v = (raw ?? "").trim()
  if (v === "user") return "account"
  if (v === "account" || v === "project" || v === "team") return v
  return null
}

const mapGovernanceError = (err: unknown) => {
  if (err instanceof ProGovernanceError) {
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

export const ProGovernanceRoutes = HttpRouter.addAll(
  Effect.gen(function*() {
    const auth = yield* Auth
    const gov = yield* ProGovernanceService

    const authenticate = (req: HttpServerRequest.HttpServerRequest) =>
      auth.resolveHeaders(
        normalizeV1AuthHeaders(req.headers as Readonly<Record<string, string | undefined>>),
        req.method
      )

    return [
      declareRoute(ROUTE_LIST_SCOPED_CAPABILITIES, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const scope = parseOwnerScopeParam(params["scope"])
          const scopeId = (params["scopeId"] ?? "").trim()
          if (!scope || !scopeId) return yield* jsonError(400, "Invalid scope or scopeId.")
          const capabilities = yield* gov.listScopedCapabilities(principal.accountId, scope, scopeId)
          return yield* jsonResponse({ capabilities }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_UPSERT_SCOPED_CAPABILITY, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const scope = parseOwnerScopeParam(params["scope"])
          const scopeId = (params["scopeId"] ?? "").trim()
          if (!scope || !scopeId) return yield* jsonError(400, "Invalid scope or scopeId.")
          const body = yield* decodeJsonBody(UpsertScopedCapabilityRequestSchema, req)
          const capability = yield* gov.upsertScopedCapability(principal.accountId, scope, scopeId, body)
          return yield* jsonResponse({ capability }, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_INVOKE_SCOPED_CAPABILITY, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const scope = parseOwnerScopeParam(params["scope"])
          const scopeId = (params["scopeId"] ?? "").trim()
          const capabilityId = (params["capabilityId"] ?? "").trim()
          if (!scope || !scopeId || !capabilityId) return yield* jsonError(400, "Invalid parameters.")
          const body = yield* decodeJsonBody(InvokeScopedCapabilityRequestSchema, req)
          const out = yield* gov.invokeScopedCapability(
            principal.accountId,
            scope,
            scopeId,
            capabilityId,
            body
          )
          return yield* jsonResponse(out, out.status === "pending_approval" ? 202 : 200, {
            "cache-control": "no-store"
          })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_LIST_SCOPED_GRANTS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const scope = parseOwnerScopeParam(params["scope"])
          const scopeId = (params["scopeId"] ?? "").trim()
          if (!scope || !scopeId) return yield* jsonError(400, "Invalid scope or scopeId.")
          const grants = yield* gov.listScopedGrants(principal.accountId, scope, scopeId)
          return yield* jsonResponse({ grants }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_ISSUE_SCOPED_GRANT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const scope = parseOwnerScopeParam(params["scope"])
          const scopeId = (params["scopeId"] ?? "").trim()
          if (!scope || !scopeId) return yield* jsonError(400, "Invalid scope or scopeId.")
          const body = yield* decodeJsonBody(IssueScopedGrantRequestSchema, req)
          const grant = yield* gov.issueScopedGrant(principal.accountId, scope, scopeId, body)
          return yield* jsonResponse({ grant }, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_REVOKE_SCOPED_GRANT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const scope = parseOwnerScopeParam(params["scope"])
          const scopeId = (params["scopeId"] ?? "").trim()
          const grantId = (params["grantId"] ?? "").trim()
          if (!scope || !scopeId || !grantId) return yield* jsonError(400, "Invalid parameters.")
          const grant = yield* gov.revokeScopedGrant(principal.accountId, scope, scopeId, grantId)
          return yield* jsonResponse({ grant }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_GET_DISCLOSURE_POLICY, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const scope = parseOwnerScopeParam(params["scope"])
          const rawScopeId = (params["scopeId"] ?? "").trim()
          const scopeId = scope === "account" && rawScopeId === "me" ? principal.accountId : rawScopeId
          if (!scope || !scopeId) return yield* jsonError(400, "Invalid scope or scopeId.")
          const policy = yield* gov.getDisclosurePolicy(principal.accountId, scope, scopeId)
          return yield* jsonResponse({ policy }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_PUT_DISCLOSURE_POLICY, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const scope = parseOwnerScopeParam(params["scope"])
          const rawScopeId = (params["scopeId"] ?? "").trim()
          const scopeId = scope === "account" && rawScopeId === "me" ? principal.accountId : rawScopeId
          if (!scope || !scopeId) return yield* jsonError(400, "Invalid scope or scopeId.")
          const body = yield* decodeJsonBody(PutDisclosurePolicyRequestSchema, req)
          const policy = yield* gov.putDisclosurePolicy(principal.accountId, scope, scopeId, body)
          return yield* jsonResponse({ policy }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_PROJECT_ACP_CONSULT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const projectId = (params["id"] ?? "").trim()
          if (!projectId) return yield* jsonError(400, "Missing project id.")
          const body = yield* decodeJsonBody(AcpConsultRequestSchema, req)
          const out = yield* gov.consultProjectPeerAcp(principal.accountId, projectId, body)
          return yield* jsonResponse(out, out.status === "pending_signoff" ? 202 : 200, {
            "cache-control": "no-store"
          })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_V1_CREATE_VAULT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const body = yield* decodeJsonBody(CreateVaultRequestSchema, req)
          const vault = yield* gov.createVault(principal.accountId, body)
          return yield* jsonResponse(vault, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_V1_LIST_VAULTS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const url = new URL(req.url, "http://localhost")
          const includeArchived = url.searchParams.get("include_archived") === "true"
          const data = yield* gov.listVaults(principal.accountId, includeArchived)
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_V1_GET_VAULT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const vault = yield* gov.getVault(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(vault, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_V1_UPDATE_VAULT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(UpdateVaultPatchSchema, req)
          const vault = yield* gov.updateVault(principal.accountId, params["id"] ?? "", body)
          return yield* jsonResponse(vault, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_V1_DELETE_VAULT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const vault = yield* gov.archiveVault(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse({ id: vault.id, type: "vault_deleted", deleted: true }, 200, {
            "cache-control": "no-store"
          })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_V1_ARCHIVE_VAULT, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const vault = yield* gov.archiveVault(principal.accountId, params["id"] ?? "")
          return yield* jsonResponse(vault, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_V1_CREATE_VAULT_CREDENTIAL, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(UpsertVaultCredentialRequestSchema, req)
          const cred = yield* gov.upsertVaultCredential(principal.accountId, params["id"] ?? "", body)
          return yield* jsonResponse(cred, 201, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_V1_LIST_VAULT_CREDENTIALS, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const url = new URL(req.url, "http://localhost")
          const includeArchived = url.searchParams.get("include_archived") === "true"
          const data = yield* gov.listVaultCredentials(
            principal.accountId,
            params["id"] ?? "",
            includeArchived
          )
          return yield* jsonResponse({ data, has_more: false }, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_V1_GET_VAULT_CREDENTIAL, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const cred = yield* gov.getVaultCredential(
            principal.accountId,
            params["id"] ?? "",
            params["cid"] ?? ""
          )
          return yield* jsonResponse(cred, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_V1_UPDATE_VAULT_CREDENTIAL, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const body = yield* decodeJsonBody(UpsertVaultCredentialRequestSchema, req)
          const cred = yield* gov.upsertVaultCredential(
            principal.accountId,
            params["id"] ?? "",
            body,
            params["cid"] ?? ""
          )
          return yield* jsonResponse(cred, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_V1_ARCHIVE_VAULT_CREDENTIAL, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const cred = yield* gov.archiveVaultCredential(
            principal.accountId,
            params["id"] ?? "",
            params["cid"] ?? ""
          )
          return yield* jsonResponse(cred, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      ),

      declareRoute(ROUTE_V1_VALIDATE_VAULT_CREDENTIAL, (req) =>
        Effect.gen(function*() {
          const principal = yield* authenticate(req)
          const params = yield* HttpRouter.params
          const out = yield* gov.validateVaultCredentialOAuth(
            principal.accountId,
            params["id"] ?? "",
            params["cid"] ?? ""
          )
          return yield* jsonResponse(out, 200, { "cache-control": "no-store" })
        }).pipe(Effect.catch(mapGovernanceError))
      )
    ]
  })
)
