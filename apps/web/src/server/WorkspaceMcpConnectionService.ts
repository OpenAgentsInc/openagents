import { randomBytes } from "node:crypto"
import { Config, Context, Effect, Layer } from "effect"
import {
  type ActionScopeKind,
  effectSatisfies
} from "@openagentsinc/shared/action-catalog.ts"
import {
  admitMcpEndpointUrl,
  admitMcpResponseSize,
  admitMcpToolCall,
  type McpProxyPolicyDecision,
  resolveMcpToolRequiredEffect,
  type WorkspaceMcpConnectionSummary
} from "@openagentsinc/shared/workspace-mcp-connections.ts"
import {
  McpCredentialVault,
  type McpCredentialVaultApi,
  type VaultError
} from "../mcp/CredentialVault.ts"
import {
  McpGateway,
  type McpGatewayApi,
  type McpGatewayError
} from "../mcp/Gateway.ts"
import type { InsecureEndpointError } from "../mcp/OAuthPolicy.ts"
import {
  ActionInvokeError,
  ActionInvokeService,
  type ActionInvokeServiceApi,
  type RegisteredActionHandlerSpec
} from "./ActionInvokeService.ts"
import { PersistedMap, type SubstratePersistenceAdapter } from "./substrateSqliteStore.ts"

interface StoredMcpConnectionDoc {
  readonly connectionId: string
  readonly scope: ActionScopeKind
  readonly scopeId: string
  readonly vaultProjectId: string
  name: string
  url: string
  enabled: boolean
  authMode: "oauth" | "bearer" | "none"
  visibility: "workspace" | "protected"
  readonly ownerAccountId: string
  toolAllowlist: Array<string>
  toolDenylist: Array<string>
  requireManageForDestructive: boolean
  cachedToolCount: number
  readonly createdAtMs: number
  updatedAtMs: number
}

export interface WorkspaceMcpConnectionServiceApi {
  readonly getConnectionDocSync: (
    scope: ActionScopeKind,
    scopeId: string,
    connectionId: string
  ) => StoredMcpConnectionDoc | undefined
}

const objSchema = (required: ReadonlyArray<string> = []): Record<string, unknown> => ({
  type: "object",
  additionalProperties: true,
  ...(required.length > 0 ? { required } : {})
})

const toPolicyError = (
  decision: Exclude<McpProxyPolicyDecision, { readonly ok: true }>
): ActionInvokeError =>
  new ActionInvokeError({
    status: decision.status,
    code: decision.code,
    message: decision.message
  })

const mapVaultErr = (err: VaultError | InsecureEndpointError): ActionInvokeError => {
  if (err._tag === "InsecureEndpointError") {
    return new ActionInvokeError({
      status: 400,
      code: "insecure_scheme",
      message: err.reason
    })
  }
  return new ActionInvokeError({
    status: err.reason === "not_found" ? 404 : err.reason === "invalid_input" ? 400 : 500,
    code: err.reason === "not_found" ? "resource_not_found" : "mcp_vault_error",
    message: err.message
  })
}

const mapGatewayErr = (err: McpGatewayError): ActionInvokeError =>
  new ActionInvokeError({
    status: err.status,
    code: err.code ?? "mcp_gateway_error",
    message: err.message,
    ...(err.diagnostics && err.diagnostics.length > 0
      ? { reason: err.diagnostics.join("; ") }
      : {})
  })

export const makeWorkspaceMcpConnectionServiceImpl = (deps: {
  readonly actionInvoke: ActionInvokeServiceApi
  readonly vault: McpCredentialVaultApi
  readonly gateway: McpGatewayApi
  readonly allowLoopbackDev?: boolean | undefined
  readonly persistence?: SubstratePersistenceAdapter | undefined
}): WorkspaceMcpConnectionServiceApi => {
  const {
    actionInvoke,
    vault,
    gateway,
    allowLoopbackDev = true,
    persistence
  } = deps
  const store = persistence ?? actionInvoke.persistence

  const connections = new PersistedMap<StoredMcpConnectionDoc>(
    store,
    "workspace_mcp_connections.records"
  )

  const docKey = (
    scope: ActionScopeKind,
    scopeId: string,
    connectionId: string
  ): string => `${scope}:${scopeId}:${connectionId}`

  const vaultProjectKey = (scope: ActionScopeKind, scopeId: string): string =>
    `ws_${scope}_${scopeId}`

  const registerListing = (doc: StoredMcpConnectionDoc): void => {
    actionInvoke.registerWorkspaceResourceForListing({
      id: doc.connectionId,
      resourceType: "mcp_connection",
      scope: doc.scope,
      scopeId: doc.scopeId,
      displayName: doc.name,
      visibility: doc.visibility,
      ownerAccountId: doc.ownerAccountId,
      configuration: {
        url: doc.url,
        enabled: doc.enabled,
        auth_mode: doc.authMode,
        cached_tool_count: doc.cachedToolCount
      },
      createdAtMs: doc.createdAtMs
    })
  }

  for (const existing of connections.values()) {
    registerListing(existing)
  }

  const persistConnection = (doc: StoredMcpConnectionDoc): void => {
    connections.set(docKey(doc.scope, doc.scopeId, doc.connectionId), doc)
    registerListing(doc)
  }

  const isVisibleToCaller = (
    doc: StoredMcpConnectionDoc,
    callerAccountId: string
  ): boolean => {
    if (doc.visibility !== "protected") return true
    if (doc.ownerAccountId === callerAccountId) return true
    if (store) {
      const grantKey = `${doc.scope}:${doc.scopeId}:mcp_connection:${doc.connectionId}:${callerAccountId}`
      const grants = store.entriesRaw("workload_gov.protected_grants")
      if (grants.some(([k]) => k === grantKey)) return true
    }
    return false
  }

  const requireVisibleConnection = (
    scope: ActionScopeKind,
    scopeId: string,
    rawId: unknown,
    callerAccountId: string
  ): Effect.Effect<StoredMcpConnectionDoc, ActionInvokeError> =>
    Effect.gen(function*() {
      const connectionId = typeof rawId === "string" ? rawId.trim() : ""
      if (!connectionId) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "invalid_input",
            message: "Field 'connection_id' is required."
          })
        )
      }
      const doc = connections.get(docKey(scope, scopeId, connectionId))
      if (!doc || !isVisibleToCaller(doc, callerAccountId)) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 404,
            code: "resource_not_found",
            message: `MCP connection '${connectionId}' not found.`
          })
        )
      }
      return doc
    })

  const toPublicSummary = (
    doc: StoredMcpConnectionDoc,
    vaultFlags: { readonly hasBearerToken: boolean; readonly hasOAuthToken: boolean },
    redactedForViewOnly = false
  ): WorkspaceMcpConnectionSummary | Record<string, unknown> => {
    if (redactedForViewOnly) {
      return {
        connection_id: doc.connectionId,
        scope: doc.scope,
        scope_id: doc.scopeId,
        name: doc.name,
        enabled: doc.enabled,
        auth_mode: doc.authMode,
        visibility: doc.visibility,
        redacted: true,
        created_at_ms: doc.createdAtMs,
        updated_at_ms: doc.updatedAtMs
      }
    }
    return {
      connection_id: doc.connectionId,
      scope: doc.scope,
      scope_id: doc.scopeId,
      name: doc.name,
      url: doc.url,
      enabled: doc.enabled,
      auth_mode: doc.authMode,
      has_bearer_token: vaultFlags.hasBearerToken,
      has_oauth_token: vaultFlags.hasOAuthToken,
      visibility: doc.visibility,
      owner_account_id: doc.ownerAccountId,
      tool_allowlist: [...doc.toolAllowlist],
      tool_denylist: [...doc.toolDenylist],
      require_manage_for_destructive: doc.requireManageForDestructive,
      cached_tool_count: doc.cachedToolCount,
      created_at_ms: doc.createdAtMs,
      updated_at_ms: doc.updatedAtMs
    }
  }

  const registerConnectionAction = Effect.fn("WorkspaceMcpConnectionService.register")(
    function*({
      caller,
      input,
      scope,
      scopeId
    }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
      const name = typeof input["name"] === "string" ? input["name"].trim() : ""
      if (!name || name.length > 120) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "invalid_input",
            message: "Field 'name' (1..120 chars) is required."
          })
        )
      }
      const rawUrl = typeof input["url"] === "string" ? input["url"] : ""
      const urlDecision = admitMcpEndpointUrl({
        rawUrl,
        allowLoopbackDev
      })
      if (!urlDecision.ok) {
        return yield* Effect.fail(toPolicyError(urlDecision))
      }
      const normalizedUrl = urlDecision.normalizedUrl ?? rawUrl.trim()

      const requestedId =
        typeof input["connection_id"] === "string" ? input["connection_id"].trim() : ""
      const connectionId = requestedId || `mcpconn_${randomBytes(8).toString("hex")}`
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{2,63}$/.test(connectionId)) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "invalid_input",
            message: "Invalid connection_id format."
          })
        )
      }

      const existing = connections.get(docKey(scope, scopeId, connectionId))
      if (existing && existing.ownerAccountId !== caller.accountId) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 403,
            code: "permission_denied",
            message: "Only the connection owner can update an existing sealed MCP connection."
          })
        )
      }

      const authMode: "oauth" | "bearer" | "none" =
        input["auth_mode"] === "oauth"
          ? "oauth"
          : input["auth_mode"] === "bearer"
            ? "bearer"
            : typeof input["bearer_token"] === "string" && input["bearer_token"].trim().length > 0
              ? "bearer"
              : "none"
      const bearerToken =
        typeof input["bearer_token"] === "string" && input["bearer_token"].trim().length > 0
          ? input["bearer_token"].trim()
          : undefined
      if (authMode === "bearer" && !bearerToken && !existing) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 400,
            code: "invalid_input",
            message: "auth_mode 'bearer' requires a non-empty 'bearer_token' on initial registration."
          })
        )
      }

      const visibility = input["visibility"] === "protected" ? "protected" : "workspace"
      const enabled = input["enabled"] !== false
      const toolAllowlist = Array.isArray(input["tool_allowlist"])
        ? input["tool_allowlist"]
            .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
            .map((t) => t.trim())
        : existing?.toolAllowlist ?? []
      const toolDenylist = Array.isArray(input["tool_denylist"])
        ? input["tool_denylist"]
            .filter((t): t is string => typeof t === "string" && t.trim().length > 0)
            .map((t) => t.trim())
        : existing?.toolDenylist ?? []
      const requireManageForDestructive =
        typeof input["require_manage_for_destructive"] === "boolean"
          ? input["require_manage_for_destructive"]
          : (existing?.requireManageForDestructive ?? true)

      const vProj = vaultProjectKey(scope, scopeId)
      const publicView = yield* vault
        .upsertConnector(caller.accountId, vProj, {
          id: connectionId,
          name,
          url: normalizedUrl,
          enabled,
          authMode,
          ...(bearerToken !== undefined ? { bearerToken } : {}),
          ...(typeof input["client_id"] === "string" && input["client_id"].trim()
            ? { clientId: input["client_id"].trim() }
            : {}),
          ...(Array.isArray(input["oauth_scopes"])
            ? {
                scopes: input["oauth_scopes"].filter(
                  (s): s is string => typeof s === "string" && s.trim().length > 0
                )
              }
            : {})
        })
        .pipe(Effect.mapError(mapVaultErr))

      const nowMs = Date.now()
      const doc: StoredMcpConnectionDoc = {
        connectionId,
        scope,
        scopeId,
        vaultProjectId: vProj,
        name,
        url: normalizedUrl,
        enabled,
        authMode,
        visibility,
        ownerAccountId: existing?.ownerAccountId ?? caller.accountId,
        toolAllowlist,
        toolDenylist,
        requireManageForDestructive,
        cachedToolCount: existing?.cachedToolCount ?? 0,
        createdAtMs: existing?.createdAtMs ?? nowMs,
        updatedAtMs: nowMs
      }
      persistConnection(doc)

      if (Array.isArray(input["system_tags"])) {
        const tags = input["system_tags"].filter(
          (t): t is string => typeof t === "string" && t.trim().length > 0
        )
        for (const tag of tags) {
          yield* actionInvoke.invoke({
            caller,
            request: {
              action: "openagents.tag.assign",
              scope,
              scope_id: scopeId,
              input: {
                tag: tag.trim(),
                targets: [{ resource_type: "mcp_connection", resource_id: connectionId }]
              },
              options: { version: 1 }
            }
          })
        }
      }

      return {
        connection: toPublicSummary(doc, {
          hasBearerToken: publicView.hasBearerToken,
          hasOAuthToken: publicView.hasOAuthToken
        })
      }
    }
  )

  const listConnectionsAction = Effect.fn("WorkspaceMcpConnectionService.list")(
    function*({
      caller,
      scope,
      scopeId
    }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
      const viewOnly =
        caller.maxEffect !== undefined && !effectSatisfies(caller.maxEffect, "read")
      const visibleDocs = Array.from(connections.values())
        .filter(
          (d) =>
            d.scope === scope &&
            d.scopeId === scopeId &&
            isVisibleToCaller(d, caller.accountId)
        )
        .sort((a, b) => a.createdAtMs - b.createdAtMs)

      const out: Array<WorkspaceMcpConnectionSummary | Record<string, unknown>> = []
      for (const doc of visibleDocs) {
        const views = yield* vault
          .listConnectors(doc.ownerAccountId, doc.vaultProjectId)
          .pipe(Effect.mapError(mapVaultErr))
        const matched = views.find((v) => v.id === doc.connectionId)
        out.push(
          toPublicSummary(
            doc,
            {
              hasBearerToken: matched?.hasBearerToken ?? (doc.authMode === "bearer"),
              hasOAuthToken: matched?.hasOAuthToken ?? false
            },
            viewOnly
          )
        )
      }
      return { connections: out, count: out.length }
    }
  )

  const getConnectionAction = Effect.fn("WorkspaceMcpConnectionService.get")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const doc = yield* requireVisibleConnection(
      scope,
      scopeId,
      input["connection_id"] ?? input["resource_id"],
      caller.accountId
    )
    const views = yield* vault
      .listConnectors(doc.ownerAccountId, doc.vaultProjectId)
      .pipe(Effect.mapError(mapVaultErr))
    const matched = views.find((v) => v.id === doc.connectionId)
    const health = yield* gateway.getConnectorHealth(
      doc.ownerAccountId,
      doc.vaultProjectId,
      doc.connectionId
    )
    return {
      connection: toPublicSummary(doc, {
        hasBearerToken: matched?.hasBearerToken ?? (doc.authMode === "bearer"),
        hasOAuthToken: matched?.hasOAuthToken ?? false
      }),
      health,
      tags: actionInvoke.getResourceTags(
        scope,
        scopeId,
        "mcp_connection",
        doc.connectionId
      )
    }
  })

  const deleteConnectionAction = Effect.fn("WorkspaceMcpConnectionService.delete")(
    function*({
      caller,
      input,
      scope,
      scopeId
    }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
      const doc = yield* requireVisibleConnection(
        scope,
        scopeId,
        input["connection_id"] ?? input["resource_id"],
        caller.accountId
      )
      const deletedVault = yield* vault
        .deleteConnector(doc.ownerAccountId, doc.vaultProjectId, doc.connectionId)
        .pipe(Effect.mapError(mapVaultErr))
      connections.delete(docKey(scope, scopeId, doc.connectionId))
      return {
        connection_id: doc.connectionId,
        deleted: true,
        vault_wiped: deletedVault
      }
    }
  )

  const ensureVaultConnectorRehydrated = (
    doc: StoredMcpConnectionDoc
  ): Effect.Effect<void, ActionInvokeError> =>
    Effect.gen(function*() {
      const existingRec = yield* vault
        .getConnector(doc.ownerAccountId, doc.vaultProjectId, doc.connectionId)
        .pipe(Effect.mapError(mapVaultErr))
      if (!existingRec && doc.authMode === "none") {
        yield* vault
          .upsertConnector(doc.ownerAccountId, doc.vaultProjectId, {
            id: doc.connectionId,
            name: doc.name,
            url: doc.url,
            enabled: doc.enabled,
            authMode: "none"
          })
          .pipe(Effect.mapError(mapVaultErr))
      }
    })

  const listToolsAction = Effect.fn("WorkspaceMcpConnectionService.list_tools")(
    function*({
      caller,
      input,
      scope,
      scopeId
    }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
      const doc = yield* requireVisibleConnection(
        scope,
        scopeId,
        input["connection_id"] ?? input["resource_id"],
        caller.accountId
      )
      if (!doc.enabled) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 403,
            code: "connection_disabled",
            message: `MCP connection '${doc.connectionId}' is disabled.`
          })
        )
      }
      yield* ensureVaultConnectorRehydrated(doc)

      const bypassCache = input["bypass_cache"] === true
      const query =
        typeof input["query"] === "string" && input["query"].trim().length > 0
          ? input["query"].trim()
          : undefined

      const listed = yield* gateway
        .listProjectTools({
          accountId: doc.ownerAccountId,
          projectId: doc.vaultProjectId,
          publicOrigin: caller.origin,
          connectorId: doc.connectionId,
          ...(query !== undefined ? { query } : {}),
          bypassCache
        })
        .pipe(Effect.mapError(mapGatewayErr))

      const filteredTools = listed.tools.filter((t) => {
        if (doc.toolDenylist.includes(t.name)) return false
        if (doc.toolAllowlist.length > 0 && !doc.toolAllowlist.includes(t.name)) {
          return false
        }
        return true
      })

      doc.cachedToolCount = filteredTools.length
      doc.updatedAtMs = Date.now()
      persistConnection(doc)

      const skillsListed = yield* gateway
        .listProjectSkills({
          accountId: doc.ownerAccountId,
          projectId: doc.vaultProjectId,
          publicOrigin: caller.origin,
          connectorId: doc.connectionId
        })
        .pipe(
          Effect.catchTag("McpGatewayError", () =>
            Effect.succeed({ skills: [], authRequired: [], errors: [] })
          )
        )

      return {
        connection_id: doc.connectionId,
        tools: filteredTools,
        skills: skillsListed.skills,
        from_cache: listed.fromCache,
        auth_required: listed.authRequired
      }
    }
  )

  const callToolAction = Effect.fn("WorkspaceMcpConnectionService.call_tool")(function*({
    caller,
    input,
    scope,
    scopeId
  }: Parameters<RegisteredActionHandlerSpec["invoke"]>[0]) {
    const doc = yield* requireVisibleConnection(
      scope,
      scopeId,
      input["connection_id"] ?? input["resource_id"],
      caller.accountId
    )
    const toolName =
      typeof input["tool_name"] === "string" ? input["tool_name"].trim() : ""
    if (!toolName) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 400,
          code: "invalid_input",
          message: "Field 'tool_name' is required."
        })
      )
    }

    const rawArgs =
      input["arguments"] !== undefined
        ? input["arguments"]
        : input["args"] !== undefined
          ? input["args"]
          : {}
    if (typeof rawArgs !== "object" || rawArgs === null || Array.isArray(rawArgs)) {
      return yield* Effect.fail(
        new ActionInvokeError({
          status: 422,
          code: "invalid_tool_arguments",
          message: "Field 'arguments' must be a JSON object."
        })
      )
    }
    const argsObj = rawArgs as Readonly<Record<string, unknown>>
    const argsBytes = Buffer.byteLength(JSON.stringify(argsObj), "utf8")

    const callDecision = admitMcpToolCall({
      connectionEnabled: doc.enabled,
      toolName,
      toolAllowlist: doc.toolAllowlist,
      toolDenylist: doc.toolDenylist,
      argumentsBytes: argsBytes
    })
    if (!callDecision.ok) {
      return yield* Effect.fail(toPolicyError(callDecision))
    }

    yield* ensureVaultConnectorRehydrated(doc)

    // Inspect tool annotations via cached catalog so readOnlyHint / destructiveHint
    // map accurately to `read` vs `use` vs `manage` effect boundaries (#14528).
    const toolCatalog = yield* gateway
      .listProjectTools({
        accountId: doc.ownerAccountId,
        projectId: doc.vaultProjectId,
        publicOrigin: caller.origin,
        connectorId: doc.connectionId
      })
      .pipe(Effect.mapError(mapGatewayErr))

    const targetDescriptor = toolCatalog.tools.find((t) => t.name === toolName)
    if (targetDescriptor) {
      const ann =
        targetDescriptor.annotations &&
        typeof targetDescriptor.annotations === "object"
          ? (targetDescriptor.annotations as Record<string, unknown>)
          : {}
      const requiredEffect = resolveMcpToolRequiredEffect({
        readOnlyHint: ann["readOnlyHint"] === true,
        destructiveHint: ann["destructiveHint"] === true,
        requireManageForDestructive: doc.requireManageForDestructive
      })
      if (caller.maxEffect !== undefined && !effectSatisfies(caller.maxEffect, requiredEffect)) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 403,
            code: "permission_denied",
            message: `Caller credential max_effect '${caller.maxEffect}' cannot invoke MCP tool '${toolName}' requiring '${requiredEffect}'.`,
            reason: "boundary_exceeded"
          })
        )
      }
      if (requiredEffect !== "read" && !caller.scopes.includes("mcp:write")) {
        return yield* Effect.fail(
          new ActionInvokeError({
            status: 403,
            code: "insufficient_scope",
            message: `Mutating MCP tool '${toolName}' requires 'mcp:write' scope.`
          })
        )
      }
    }

    const timeoutMs =
      typeof input["timeout_ms"] === "number" &&
      Number.isFinite(input["timeout_ms"]) &&
      input["timeout_ms"] >= 100 &&
      input["timeout_ms"] <= 120_000
        ? Math.trunc(input["timeout_ms"])
        : 30_000

    const outcome = yield* gateway
      .callConnectorTool({
        accountId: doc.ownerAccountId,
        projectId: doc.vaultProjectId,
        connectorId: doc.connectionId,
        toolName,
        arguments: argsObj,
        ...(typeof input["request_state"] === "string"
          ? { requestState: input["request_state"] }
          : {}),
        ...(input["input_responses"] &&
        typeof input["input_responses"] === "object" &&
        !Array.isArray(input["input_responses"])
          ? { inputResponses: input["input_responses"] as any }
          : {}),
        publicOrigin: caller.origin,
        timeoutMs
      })
      .pipe(Effect.mapError(mapGatewayErr))

    const respBytes = Buffer.byteLength(JSON.stringify(outcome), "utf8")
    const sizeDecision = admitMcpResponseSize(respBytes)
    if (!sizeDecision.ok) {
      return yield* Effect.fail(toPolicyError(sizeDecision))
    }

    return {
      connection_id: doc.connectionId,
      tool_name: toolName,
      outcome
    }
  })

  const specs: ReadonlyArray<RegisteredActionHandlerSpec> = [
    {
      name: "openagents.connection.mcp.register",
      version: 1,
      description:
        "Register or update a sealed remote MCP server connection backed by McpCredentialVault without exposing upstream credentials.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["name", "url"]),
      invoke: registerConnectionAction
    },
    {
      name: "openagents.connection.mcp.list",
      version: 1,
      description:
        "List non-secret metadata for workspace MCP connections with view/read redaction and protected holdout filtering.",
      effect: "view",
      idempotency: "no_side_effects",
      inputSchema: objSchema(),
      invoke: listConnectionsAction
    },
    {
      name: "openagents.connection.mcp.get",
      version: 1,
      description:
        "Inspect non-secret configuration, circuit-breaker health, and tags for a workspace MCP connection.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["connection_id"]),
      invoke: getConnectionAction
    },
    {
      name: "openagents.connection.mcp.delete",
      version: 1,
      description:
        "Revoke a workspace MCP connection and permanently wipe its encrypted credentials in McpCredentialVault.",
      effect: "manage",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["connection_id"]),
      invoke: deleteConnectionAction
    },
    {
      name: "openagents.connection.mcp.list_tools",
      version: 1,
      description:
        "Discover cached or live MCP tools and SEP-2640 skills exposed by a sealed remote MCP connection.",
      effect: "read",
      idempotency: "no_side_effects",
      inputSchema: objSchema(["connection_id"]),
      invoke: listToolsAction
    },
    {
      name: "openagents.connection.mcp.call_tool",
      version: 1,
      description:
        "Invoke a remote MCP tool through sealed host credentials with pre-send inputSchema validation, post-receive outputSchema validation, and dynamic read/use/manage effect enforcement.",
      effect: "read",
      idempotency: "idempotency_key",
      inputSchema: objSchema(["connection_id", "tool_name"]),
      invoke: callToolAction
    }
  ]

  actionInvoke.registerActions(specs)

  return {
    getConnectionDocSync: (scope, scopeId, connectionId) =>
      connections.get(docKey(scope, scopeId, connectionId))
  }
}

export class WorkspaceMcpConnectionService extends Context.Service<
  WorkspaceMcpConnectionService,
  WorkspaceMcpConnectionServiceApi
>()("openagents/server/WorkspaceMcpConnectionService") {
  static readonly makeMemory = makeWorkspaceMcpConnectionServiceImpl

  static readonly layerFromEnv = Layer.effect(
    WorkspaceMcpConnectionService,
    Effect.gen(function*() {
      const actionInvoke = yield* ActionInvokeService
      const vault = yield* McpCredentialVault
      const gateway = yield* McpGateway
      const nodeEnv = yield* Effect.gen(function*() {
        return yield* Config.String("NODE_ENV").pipe(Config.withDefault("development"))
      }).pipe(Effect.orElseSucceed(() => "development"))
      return makeWorkspaceMcpConnectionServiceImpl({
        actionInvoke,
        vault,
        gateway,
        allowLoopbackDev: nodeEnv.trim().toLowerCase() !== "production"
      })
    })
  )
}
