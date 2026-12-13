import { timingSafeEqual } from "node:crypto"
import { Effect, Layer, Schema } from "effect"
import { McpProtocol, McpServer } from "effect/ai"
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http"
import { AcpRegistryService } from "../server/AcpRegistryService.ts"
import { ActionInvokeService } from "../server/ActionInvokeService.ts"
import { AgentRuntimeStore } from "../server/AgentRuntimeStore.ts"
import { Auth } from "../server/Auth.ts"
import { BriefingService } from "../server/BriefingService.ts"
import { BrowserSessionVault } from "../server/BrowserSessionVault.ts"
import { CapabilityGrantService } from "../server/CapabilityGrantService.ts"
import { ConsumerOAuthService } from "../server/ConsumerOAuthService.ts"
import { ScopedConnectorService } from "../server/connectors/ScopedConnectorService.ts"
import { DesktopHostHub } from "../server/DesktopHostHub.ts"
import { GitHubPrService } from "../server/GitHubPrService.ts"
import { InteractionService } from "../server/InteractionService.ts"
import { ManagedPolicy } from "../server/ManagedPolicy.ts"
import { MemoryLedgerStore } from "../server/MemoryLedgerStore.ts"
import { ProContextService } from "../server/ProContextService.ts"
import { ProGovernanceService } from "../server/ProGovernanceService.ts"
import { ProjectCoordinator } from "../server/ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "../server/ProjectWorkspaceStore.ts"
import { ProWorkAndSurfaceService } from "../server/ProWorkAndSurfaceService.ts"
import { RemoteRuntimeAdapter } from "../server/runtimes/RemoteRuntimeAdapter.ts"
import { SecretProviderRegistry } from "../server/secrets/SecretProvider.ts"
import { SessionEventStore } from "../server/SessionEventStore.ts"
import { SessionHub } from "../server/SessionHub.ts"
import { SyncTokenService } from "../server/SyncTokenService.ts"
import { TeamProjectStore } from "../server/TeamProjectStore.ts"
import { TestTimeCapabilityService } from "../server/TestTimeCapabilityService.ts"
import { TraceArchiveStore } from "../server/TraceArchiveStore.ts"
import { UrlReaderService } from "../server/UrlReaderService.ts"
import { callerToMcpAccount } from "./ActionBusControlPlane.ts"
import {
  makeControlPlaneRegistrations,
  OPENAGENTS_MCP_SERVER_META
} from "./ControlPlaneServer.ts"
import { McpCredentialVault } from "./CredentialVault.ts"
import { McpGateway } from "./Gateway.ts"
import {
  handleEventsJsonRpc,
  isEventsMethod,
  McpEvents,
  verifyWebhookSignature
} from "./ext/Events.ts"
import { handleTasksJsonRpc, isTasksMethod, McpTasks } from "./ext/Tasks.ts"
import { verifyDpopProof } from "./OAuthExtensions.ts"
import {
  ALL_MCP_SCOPES,
  authenticateMcpHttpRequest,
  buildClientIdMetadataDocument,
  buildProtectedResourceMetadata,
  resolveRequestOrigin,
  type McpAccountContext
} from "./OAuthServer.ts"
import {
  GatewayCallInputSchema,
  GatewayDescribeInputSchema,
  GatewayExecuteInputSchema,
  GatewayResumeInputSchema,
  GatewaySearchInputSchema,
  GatewaySkillsInputSchema,
  makeProgressiveGatewayRegistrations,
  McpGatewayError,
  OPENAGENTS_PROGRESSIVE_MCP_META,
  ProgressiveGateway
} from "./ProgressiveGateway.ts"
import { withMcpSpan } from "./Telemetry.ts"

/**
 * HTTP routes for the OpenAgents MCP `2026-07-28` Streamable HTTP endpoint (`POST /mcp`)
 * and OAuth 2.1 discovery documents (`/.well-known/oauth-protected-resource*` & `/.well-known/oauth-client.json`).
 *
 * Uses `effect@4.1.7` `McpServer.layerHttpRequestScoped` (`McpProtocol.v2026_07_28`)
 * inside a scoped sub-handler so:
 *  - Every `POST /mcp` executes purely within the HTTP request scope (Vercel Fluid Compute safe)
 *  - RFC 9728 HTTP `401` / `403` `WWW-Authenticate: Bearer` challenges run BEFORE MCP dispatch
 *  - `GET /mcp` and `DELETE /mcp` return strict `405 Method Not Allowed` (`Allow: POST, OPTIONS`)
 *  - Untrusted browser `Origin` headers are rejected with `403 Forbidden` (DNS-rebinding protection)
 *  - `io.modelcontextprotocol/tasks` (`tasks/get`, `tasks/update`, `tasks/cancel`) dispatches to `McpTasks`
 *  - All standard MCP `2026-07-28` RPCs (`server/discover`, `tools/*`, `resources/*`, `prompts/*`, `skills/*`, `completion/*`, `ping`)
 *    execute through `effect@4.1.7`'s native `McpServer.layerHttpRequestScoped`.
 */

const DEFAULT_ALLOWED_ORIGINS = [
  "https://openagents.com",
  "https://www.openagents.com",
  "http://127.0.0.1:5173",
  "http://localhost:5173",
  "http://127.0.0.1:4173",
  "http://localhost:4173"
] as const

const parseAllowedOrigins = (extra?: ReadonlyArray<string> | undefined): ReadonlyArray<string> => {
  const fromEnv = (process.env["OA_MCP_ALLOWED_ORIGINS"] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
  return Array.from(new Set([...DEFAULT_ALLOWED_ORIGINS, ...fromEnv, ...(extra ?? [])]))
}

const isAllowedOrigin = (
  originHeader: string | undefined,
  requestOrigin: string,
  allowedOrigins: ReadonlyArray<string>
): boolean => {
  if (!originHeader || originHeader.trim().length === 0) return true
  const trimmed = originHeader.trim()
  if (trimmed === requestOrigin) return true
  if (allowedOrigins.includes(trimmed)) return true
  return false
}

const jsonHeaders = {
  "content-type": "application/json; charset=utf-8"
} as const

const wellKnownCacheHeaders = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "public, max-age=300",
  "access-control-allow-origin": "*"
} as const

const corsHeadersFor = (originHeader: string | undefined): Record<string, string> => ({
  ...(originHeader ? { "access-control-allow-origin": originHeader, vary: "Origin" } : {}),
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers":
    "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Method, Mcp-Name",
  "access-control-expose-headers": "MCP-Protocol-Version, WWW-Authenticate"
})

const makeJsonResp = (
  body: unknown,
  status = 200,
  headers?: Record<string, string>
) =>
  HttpServerResponse.json(body, { status, ...(headers ? { headers } : {}) }).pipe(
    Effect.orElseSucceed(() => HttpServerResponse.text(JSON.stringify(body), { status, headers: { ...jsonHeaders, ...(headers ?? {}) } }))
  )

const toLowercaseHeaders = (
  req: HttpServerRequest.HttpServerRequest
): Record<string, string | undefined> => {
  const out: Record<string, string | undefined> = {}
  for (const [k, v] of Object.entries(req.headers)) {
    out[k.toLowerCase()] = v
  }
  return out
}

const inspectJsonRpcEnvelope = (
  rawText: string
): {
  readonly validJson: boolean
  readonly isBatch: boolean
  readonly id?: unknown
  readonly method?: string | undefined
  readonly targetName?: string | undefined
  readonly params?: unknown
} => {
  try {
    const parsed = JSON.parse(rawText) as unknown
    if (Array.isArray(parsed)) {
      return { validJson: true, isBatch: true }
    }
    if (typeof parsed !== "object" || parsed === null) {
      return { validJson: true, isBatch: false }
    }
    const rec = parsed as Record<string, unknown>
    const method = typeof rec["method"] === "string" ? rec["method"] : undefined
    const params = rec["params"]
    let targetName: string | undefined
    if (params && typeof params === "object" && !Array.isArray(params)) {
      const p = params as Record<string, unknown>
      if (typeof p["name"] === "string") targetName = p["name"]
      else if (typeof p["uri"] === "string") targetName = p["uri"]
    }
    return {
      validJson: true,
      isBatch: false,
      id: rec["id"],
      method,
      targetName,
      params
    }
  } catch {
    return { validJson: false, isBatch: false }
  }
}

const verifySandboxBridgeToken = (req: HttpServerRequest.HttpServerRequest): boolean => {
  const expected = (process.env["OA_SANDBOX_BRIDGE_TOKEN"] ?? "").trim()
  if (expected.length === 0) return false
  const rawHeader = req.headers["x-oa-sandbox-token"]
  const candidate = typeof rawHeader === "string" ? rawHeader.trim() : ""
  if (candidate.length === 0) return false
  const a = Buffer.from(candidate)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

const GatewayResourceBodySchema = Schema.Struct({
  uri: Schema.String,
  accountId: Schema.optional(Schema.String),
  projectId: Schema.optional(Schema.String),
  project_id: Schema.optional(Schema.String)
})

const mergeOptionalLayers = (
  layers: ReadonlyArray<Layer.Layer<any>>
): Layer.Layer<any> => Layer.mergeAll(...(layers as [Layer.Layer<any>, ...Array<Layer.Layer<any>>]))

export interface McpHttpRoutesOptions {
  readonly allowedOrigins?: ReadonlyArray<string> | undefined
  readonly allowLoopbackWebhooks?: boolean | undefined
}

export const makeMcpHttpRoutes = (options?: McpHttpRoutesOptions) =>
  HttpRouter.addAll(
    Effect.gen(function*() {
      const auth = yield* Auth
      const hub = yield* SessionHub
      const store = yield* SessionEventStore
      const desktopHub = yield* DesktopHostHub
      const teamProjectStoreOpt = yield* Effect.serviceOption(TeamProjectStore)
      const projectWorkspaceStoreOpt = yield* Effect.serviceOption(ProjectWorkspaceStore)
      const projectCoordinatorOpt = yield* Effect.serviceOption(ProjectCoordinator)
      const memoryLedgerStoreOpt = yield* Effect.serviceOption(MemoryLedgerStore)
      const traceArchiveStoreOpt = yield* Effect.serviceOption(TraceArchiveStore)
      const gitHubPrServiceOpt = yield* Effect.serviceOption(GitHubPrService)
      const mcpGatewayOpt = yield* Effect.serviceOption(McpGateway)
      const mcpCredentialVaultOpt = yield* Effect.serviceOption(McpCredentialVault)
      const agentRuntimeStoreOpt = yield* Effect.serviceOption(AgentRuntimeStore)
      const acpRegistryServiceOpt = yield* Effect.serviceOption(AcpRegistryService)
      const managedPolicyOpt = yield* Effect.serviceOption(ManagedPolicy)
      const secretProviderRegistryOpt = yield* Effect.serviceOption(SecretProviderRegistry)
      const remoteRuntimeAdapterOpt = yield* Effect.serviceOption(RemoteRuntimeAdapter)
      const capabilityGrantServiceOpt = yield* Effect.serviceOption(CapabilityGrantService)
      const testTimeCapabilityServiceOpt = yield* Effect.serviceOption(TestTimeCapabilityService)
      const browserSessionVaultOpt = yield* Effect.serviceOption(BrowserSessionVault)
      const urlReaderOpt = yield* Effect.serviceOption(UrlReaderService)
      const consumerOAuthServiceOpt = yield* Effect.serviceOption(ConsumerOAuthService)
      const scopedConnectorServiceOpt = yield* Effect.serviceOption(ScopedConnectorService)
      const briefingServiceOpt = yield* Effect.serviceOption(BriefingService)
      const interactionServiceOpt = yield* Effect.serviceOption(InteractionService)
      const proContextServiceOpt = yield* Effect.serviceOption(ProContextService)
      const proGovernanceServiceOpt = yield* Effect.serviceOption(ProGovernanceService)
      const proWorkAndSurfaceServiceOpt = yield* Effect.serviceOption(ProWorkAndSurfaceService)
      const actionInvokeServiceOpt = yield* Effect.serviceOption(ActionInvokeService)
      const syncTokensOpt = yield* Effect.serviceOption(SyncTokenService)
      const isSessionRevoked =
        syncTokensOpt._tag === "Some"
          ? (sid: string) => syncTokensOpt.value.isSessionRevoked(sid)
          : undefined
      const resolveCollaboratorToken =
        actionInvokeServiceOpt._tag === "Some"
          ? (raw: string, origin: string) =>
              actionInvokeServiceOpt.value
                .resolveBearerCaller(raw, origin)
                .pipe(Effect.map((c) => (c ? callerToMcpAccount(c) : null)))
          : undefined
      const eventsOpt = yield* Effect.serviceOption(McpEvents)
      const eventsService =
        eventsOpt._tag === "Some"
          ? eventsOpt.value
          : McpEvents.makeMemory({ allowLoopbackWebhooks: options?.allowLoopbackWebhooks })
      const seenDpopJtis = new Set<string>()
      const allowedOrigins = parseAllowedOrigins(options?.allowedOrigins)

      const tasksService = yield* McpTasks.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(SessionHub, hub),
            Layer.succeed(SessionEventStore, store)
          )
        ),
        Layer.build,
        Effect.map((ctx) => ctx.mapUnsafe.get(McpTasks.key) as McpTasks["Service"])
      )

      const optionalServiceLayers: Array<Layer.Layer<any>> = [
        Layer.succeed(Auth, auth),
        Layer.succeed(SessionHub, hub),
        Layer.succeed(SessionEventStore, store),
        Layer.succeed(DesktopHostHub, desktopHub)
      ]
      if (teamProjectStoreOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(TeamProjectStore, teamProjectStoreOpt.value))
      }
      if (projectWorkspaceStoreOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(ProjectWorkspaceStore, projectWorkspaceStoreOpt.value))
      }
      if (projectCoordinatorOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(ProjectCoordinator, projectCoordinatorOpt.value))
      }
      if (memoryLedgerStoreOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(MemoryLedgerStore, memoryLedgerStoreOpt.value))
      }
      if (traceArchiveStoreOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(TraceArchiveStore, traceArchiveStoreOpt.value))
      }
      if (gitHubPrServiceOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(GitHubPrService, gitHubPrServiceOpt.value))
      }
      if (mcpGatewayOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(McpGateway, mcpGatewayOpt.value))
      }
      if (mcpCredentialVaultOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(McpCredentialVault, mcpCredentialVaultOpt.value))
      }
      if (agentRuntimeStoreOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(AgentRuntimeStore, agentRuntimeStoreOpt.value))
      }
      if (acpRegistryServiceOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(AcpRegistryService, acpRegistryServiceOpt.value))
      }
      if (managedPolicyOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(ManagedPolicy, managedPolicyOpt.value))
      }
      if (secretProviderRegistryOpt._tag === "Some") {
        optionalServiceLayers.push(
          Layer.succeed(SecretProviderRegistry, secretProviderRegistryOpt.value)
        )
      }
      if (remoteRuntimeAdapterOpt._tag === "Some") {
        optionalServiceLayers.push(
          Layer.succeed(RemoteRuntimeAdapter, remoteRuntimeAdapterOpt.value)
        )
      }
      if (capabilityGrantServiceOpt._tag === "Some") {
        optionalServiceLayers.push(
          Layer.succeed(CapabilityGrantService, capabilityGrantServiceOpt.value)
        )
      }
      if (testTimeCapabilityServiceOpt._tag === "Some") {
        optionalServiceLayers.push(
          Layer.succeed(TestTimeCapabilityService, testTimeCapabilityServiceOpt.value)
        )
      }
      if (browserSessionVaultOpt._tag === "Some") {
        optionalServiceLayers.push(
          Layer.succeed(BrowserSessionVault, browserSessionVaultOpt.value)
        )
      }
      if (urlReaderOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(UrlReaderService, urlReaderOpt.value))
      }
      if (consumerOAuthServiceOpt._tag === "Some") {
        optionalServiceLayers.push(
          Layer.succeed(ConsumerOAuthService, consumerOAuthServiceOpt.value)
        )
      }
      if (scopedConnectorServiceOpt._tag === "Some") {
        optionalServiceLayers.push(
          Layer.succeed(ScopedConnectorService, scopedConnectorServiceOpt.value)
        )
      }
      if (briefingServiceOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(BriefingService, briefingServiceOpt.value))
      }
      if (interactionServiceOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(InteractionService, interactionServiceOpt.value))
      }
      if (proContextServiceOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(ProContextService, proContextServiceOpt.value))
      }
      if (proGovernanceServiceOpt._tag === "Some") {
        optionalServiceLayers.push(Layer.succeed(ProGovernanceService, proGovernanceServiceOpt.value))
      }
      if (proWorkAndSurfaceServiceOpt._tag === "Some") {
        optionalServiceLayers.push(
          Layer.succeed(ProWorkAndSurfaceService, proWorkAndSurfaceServiceOpt.value)
        )
      }
      if (actionInvokeServiceOpt._tag === "Some") {
        optionalServiceLayers.push(
          Layer.succeed(ActionInvokeService, actionInvokeServiceOpt.value)
        )
      }

      const mergedOptionalLayer = mergeOptionalLayers(optionalServiceLayers)

      const registrations = makeControlPlaneRegistrations().pipe(
        Layer.provide(mergedOptionalLayer)
      )

      const progressiveGatewayService = yield* ProgressiveGateway.layer.pipe(
        Layer.provide(mergedOptionalLayer),
        Layer.build,
        Effect.map((ctx) => ctx.mapUnsafe.get(ProgressiveGateway.key) as ProgressiveGateway["Service"])
      )

      const progressiveRegistrations = makeProgressiveGatewayRegistrations().pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(Auth, auth),
            Layer.succeed(ProgressiveGateway, progressiveGatewayService)
          )
        )
      )

      const mcpSubLayer = McpServer.layerHttpRequestScoped({
        ...OPENAGENTS_MCP_SERVER_META,
        path: "/mcp",
        protocols: [McpProtocol.v2026_07_28],
        allowedOrigins,
        registrations
      }).pipe(Layer.provide(HttpServer.layerServices))

      const progressiveSubLayer = McpServer.layerHttpRequestScoped({
        ...OPENAGENTS_PROGRESSIVE_MCP_META,
        path: "/mcp/gateway",
        protocols: [McpProtocol.v2026_07_28],
        allowedOrigins,
        registrations: progressiveRegistrations
      }).pipe(Layer.provide(HttpServer.layerServices))

      const subWeb = HttpRouter.toWebHandler(mcpSubLayer)
      const progressiveSubWeb = HttpRouter.toWebHandler(progressiveSubLayer)
      yield* Effect.addFinalizer(() => Effect.promise(() => subWeb.dispose()).pipe(Effect.ignore))
      yield* Effect.addFinalizer(() =>
        Effect.promise(() => progressiveSubWeb.dispose()).pipe(Effect.ignore)
      )

      const prmHandler = Effect.gen(function*() {
        const req = yield* HttpServerRequest.HttpServerRequest
        const headers = toLowercaseHeaders(req)
        const origin = resolveRequestOrigin(headers)
        return yield* makeJsonResp(buildProtectedResourceMetadata(origin), 200, wellKnownCacheHeaders)
      })

      const prmGatewayHandler = Effect.gen(function*() {
        const req = yield* HttpServerRequest.HttpServerRequest
        const headers = toLowercaseHeaders(req)
        const origin = resolveRequestOrigin(headers)
        const base = buildProtectedResourceMetadata(origin)
        return yield* makeJsonResp(
          {
            ...base,
            resource: `${origin.replace(/\/+$/, "")}/mcp/gateway`,
            resource_name: "OpenAgents Progressive MCP Tool Gateway"
          },
          200,
          wellKnownCacheHeaders
        )
      })

      const cimdHandler = Effect.gen(function*() {
        const req = yield* HttpServerRequest.HttpServerRequest
        const headers = toLowercaseHeaders(req)
        const origin = resolveRequestOrigin(headers)
        return yield* makeJsonResp(buildClientIdMetadataDocument(origin), 200, wellKnownCacheHeaders)
      })

      const methodNotAllowedHandler = Effect.gen(function*() {
        const req = yield* HttpServerRequest.HttpServerRequest
        const originHeader = req.headers["origin"]
        return yield* makeJsonResp(
          {
            jsonrpc: "2.0",
            id: null,
            error: {
              code: -32600,
              message: `HTTP ${req.method} is not allowed on stateless MCP 2026-07-28 endpoint /mcp; use POST.`
            }
          },
          405,
          {
            Allow: "POST, OPTIONS",
            ...corsHeadersFor(originHeader)
          }
        )
      })

      const optionsHandler = Effect.gen(function*() {
        const req = yield* HttpServerRequest.HttpServerRequest
        const headers = toLowercaseHeaders(req)
        const requestOrigin = resolveRequestOrigin(headers)
        const originHeader = headers["origin"]
        if (!isAllowedOrigin(originHeader, requestOrigin, allowedOrigins)) {
          return yield* makeJsonResp(
            { error: "Origin not allowed" },
            403
          )
        }
        return HttpServerResponse.empty({
          status: 204,
          headers: {
            Allow: "POST, OPTIONS",
            ...corsHeadersFor(originHeader)
          }
        })
      })

      const postMcpHandler = Effect.gen(function*() {
        const req = yield* HttpServerRequest.HttpServerRequest
        const headers = toLowercaseHeaders(req)
        const requestOrigin = resolveRequestOrigin(headers)
        const originHeader = headers["origin"]

        // 1. Origin check (DNS-rebinding protection per MCP 2026-07-28)
        if (!isAllowedOrigin(originHeader, requestOrigin, allowedOrigins)) {
          return yield* makeJsonResp(
            {
              jsonrpc: "2.0",
              id: null,
              error: { code: -32600, message: "Origin not allowed" }
            },
            403
          )
        }

        // Read body once so we can inspect method/target for scope checks & tasks/* dispatch,
        // and forward exact raw bytes to Effect's McpServer.layerHttpRequestScoped handler.
        const rawBody = yield* req.text.pipe(Effect.orElseSucceed(() => ""))
        const inspected = inspectJsonRpcEnvelope(rawBody)

        const headerMethod = headers["mcp-method"]?.trim()
        const headerNameRaw = headers["mcp-name"]?.trim()
        const decodedHeaderName =
          headerNameRaw !== undefined ? McpServer.decodeNameHeader(headerNameRaw) : undefined
        const effectiveMethod = headerMethod || inspected.method
        const effectiveTarget = decodedHeaderName ?? inspected.targetName

        // 2. Optional RFC 9449 DPoP proof verification when `Authorization: DPoP <token>` is presented
        const rawAuthHeader = headers["authorization"]
        const effectiveHeaders: Record<string, string | undefined> = { ...headers }
        if (rawAuthHeader && /^DPoP\s+/i.test(rawAuthHeader)) {
          const dpopToken = rawAuthHeader.replace(/^DPoP\s+/i, "").trim()
          const dpopCheck = yield* verifyDpopProof({
            proofJwt: headers["dpop"],
            expectedMethod: "POST",
            expectedUrl: `${requestOrigin}/mcp`,
            accessToken: dpopToken,
            seenJtis: seenDpopJtis
          }).pipe(Effect.result)
          if (dpopCheck._tag === "Failure") {
            return yield* makeJsonResp(
              {
                error: "invalid_dpop_proof",
                error_description: dpopCheck.failure.message
              },
              401,
              {
                "www-authenticate": `DPoP error="invalid_dpop_proof", error_description="${dpopCheck.failure.message.replace(/"/g, '\\"')}"`,
                ...corsHeadersFor(originHeader)
              }
            )
          }
          // Promote verified DPoP token into Bearer header for unified downstream Auth validation
          effectiveHeaders["authorization"] = `Bearer ${dpopToken}`
        }

        // 2b. OAuth 2.1 / RFC 9728 authentication & scope check (BEFORE MCP dispatch!)
        const authResult = yield* authenticateMcpHttpRequest({
          auth,
          headers: effectiveHeaders,
          httpMethod: "POST",
          origin: requestOrigin,
          resourcePath: "/mcp",
          mcpMethod: effectiveMethod,
          mcpTarget: effectiveTarget,
          isSessionRevoked,
          resolveCollaboratorToken
        }).pipe(Effect.result)

        if (authResult._tag === "Failure") {
          const failure = authResult.failure
          return yield* makeJsonResp(
            {
              error: failure.error,
              error_description: failure.errorDescription
            },
            failure.status,
            {
              "www-authenticate": failure.wwwAuthenticate,
              ...corsHeadersFor(originHeader)
            }
          )
        }
        const account = authResult.success

        // 3. Intercept `io.modelcontextprotocol/tasks` (SEP-2663) & `io.modelcontextprotocol/events` (SEP-3415)
        if (isTasksMethod(effectiveMethod) || isEventsMethod(effectiveMethod)) {
          const protoHeader = headers["mcp-protocol-version"]?.trim()
          if (protoHeader !== undefined && protoHeader !== "2026-07-28") {
            return yield* makeJsonResp(
              {
                jsonrpc: "2.0",
                id: null,
                error: {
                  code: -32600,
                  message: `Unsupported MCP-Protocol-Version '${protoHeader}'`
                }
              },
              400,
              corsHeadersFor(originHeader)
            )
          }
          if (!inspected.validJson) {
            return yield* makeJsonResp(
              { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } },
              400,
              corsHeadersFor(originHeader)
            )
          }
          if (
            inspected.isBatch ||
            (typeof inspected.id !== "string" && typeof inspected.id !== "number") ||
            !inspected.method
          ) {
            return yield* makeJsonResp(
              {
                jsonrpc: "2.0",
                id: null,
                error: { code: -32600, message: "Invalid JSON-RPC request for MCP extension" }
              },
              400,
              corsHeadersFor(originHeader)
            )
          }
          if (headerMethod && headerMethod !== inspected.method) {
            return yield* makeJsonResp(
              {
                jsonrpc: "2.0",
                id: inspected.id,
                error: {
                  code: -32600,
                  message: `Mcp-Method header '${headerMethod}' does not match body method '${inspected.method}'`
                }
              },
              400,
              corsHeadersFor(originHeader)
            )
          }

          const rpcResponse = isTasksMethod(inspected.method)
            ? yield* handleTasksJsonRpc(
                {
                  id: inspected.id,
                  method: inspected.method,
                  params: inspected.params
                },
                account,
                tasksService
              ).pipe(
                withMcpSpan({
                  method: inspected.method,
                  protocolVersion: "2026-07-28",
                  transport: "http",
                  accountId: account.accountId
                })
              )
            : yield* handleEventsJsonRpc(
                {
                  id: inspected.id,
                  method: inspected.method,
                  params: inspected.params
                },
                account,
                eventsService
              ).pipe(
                withMcpSpan({
                  method: inspected.method,
                  protocolVersion: "2026-07-28",
                  transport: "http",
                  accountId: account.accountId
                })
              )
          return yield* makeJsonResp(rpcResponse, 200, {
            "mcp-protocol-version": "2026-07-28",
            ...corsHeadersFor(originHeader)
          })
        }

        // 4. Delegate all standard MCP 2026-07-28 RPCs to effect@4.1.7 McpServer.layerHttpRequestScoped
        // Supports `?mode=progressive` on POST /mcp as an alias for POST /mcp/gateway (5-tool surface)
        const reqUrl = new URL(req.url, requestOrigin)
        const useProgressive = reqUrl.searchParams.get("mode") === "progressive"
        const forwardHeaders = new Headers()
        for (const [k, v] of Object.entries(req.headers)) {
          if (v === undefined) continue
          if (k.toLowerCase() === "origin" && originHeader === requestOrigin && !allowedOrigins.includes(originHeader)) {
            continue
          }
          if (k.toLowerCase() === "authorization" && effectiveHeaders["authorization"]) {
            forwardHeaders.set(k, effectiveHeaders["authorization"])
            continue
          }
          forwardHeaders.set(k, v)
        }
        const webReq = new Request(
          useProgressive ? `${requestOrigin}/mcp/gateway` : `${requestOrigin}/mcp`,
          {
            method: "POST",
            headers: forwardHeaders,
            body: rawBody
          }
        )

        const webRes = yield* Effect.promise(() =>
          useProgressive ? progressiveSubWeb.handler(webReq) : subWeb.handler(webReq)
        )
        const resBody = yield* Effect.promise(() => webRes.arrayBuffer())
        const resHeaders: Record<string, string> = {
          ...corsHeadersFor(originHeader)
        }
        webRes.headers.forEach((v, k) => {
          resHeaders[k] = v
        })

        return HttpServerResponse.uint8Array(new Uint8Array(resBody), {
          status: webRes.status,
          headers: resHeaders
        })
      })

      const postProgressiveMcpHandler = Effect.gen(function*() {
        const req = yield* HttpServerRequest.HttpServerRequest
        const headers = toLowercaseHeaders(req)
        const requestOrigin = resolveRequestOrigin(headers)
        const originHeader = headers["origin"]

        if (!isAllowedOrigin(originHeader, requestOrigin, allowedOrigins)) {
          return yield* makeJsonResp(
            { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Origin not allowed" } },
            403
          )
        }

        const rawBody = yield* req.text.pipe(Effect.orElseSucceed(() => ""))
        const inspected = inspectJsonRpcEnvelope(rawBody)
        const headerMethod = headers["mcp-method"]?.trim()
        const headerNameRaw = headers["mcp-name"]?.trim()
        const decodedHeaderName =
          headerNameRaw !== undefined ? McpServer.decodeNameHeader(headerNameRaw) : undefined
        const effectiveMethod = headerMethod || inspected.method
        const effectiveTarget = decodedHeaderName ?? inspected.targetName

        const rawAuthHeader = headers["authorization"]
        const effectiveHeaders: Record<string, string | undefined> = { ...headers }
        if (rawAuthHeader && /^DPoP\s+/i.test(rawAuthHeader)) {
          const dpopToken = rawAuthHeader.replace(/^DPoP\s+/i, "").trim()
          const dpopCheck = yield* verifyDpopProof({
            proofJwt: headers["dpop"],
            expectedMethod: "POST",
            expectedUrl: `${requestOrigin}/mcp/gateway`,
            accessToken: dpopToken,
            seenJtis: seenDpopJtis
          }).pipe(Effect.result)
          if (dpopCheck._tag === "Failure") {
            return yield* makeJsonResp(
              { error: "invalid_dpop_proof", error_description: dpopCheck.failure.message },
              401,
              {
                "www-authenticate": `DPoP error="invalid_dpop_proof", error_description="${dpopCheck.failure.message.replace(/"/g, '\\"')}"`,
                ...corsHeadersFor(originHeader)
              }
            )
          }
          effectiveHeaders["authorization"] = `Bearer ${dpopToken}`
        }

        const authResult = yield* authenticateMcpHttpRequest({
          auth,
          headers: effectiveHeaders,
          httpMethod: "POST",
          origin: requestOrigin,
          resourcePath: "/mcp/gateway",
          mcpMethod: effectiveMethod,
          mcpTarget: effectiveTarget,
          isSessionRevoked,
          resolveCollaboratorToken
        }).pipe(Effect.result)

        if (authResult._tag === "Failure") {
          const failure = authResult.failure
          return yield* makeJsonResp(
            { error: failure.error, error_description: failure.errorDescription },
            failure.status,
            {
              "www-authenticate": failure.wwwAuthenticate,
              ...corsHeadersFor(originHeader)
            }
          )
        }

        const forwardHeaders = new Headers()
        for (const [k, v] of Object.entries(req.headers)) {
          if (v === undefined) continue
          if (k.toLowerCase() === "origin" && originHeader === requestOrigin && !allowedOrigins.includes(originHeader)) {
            continue
          }
          if (k.toLowerCase() === "authorization" && effectiveHeaders["authorization"]) {
            forwardHeaders.set(k, effectiveHeaders["authorization"])
            continue
          }
          forwardHeaders.set(k, v)
        }
        const webReq = new Request(`${requestOrigin}/mcp/gateway`, {
          method: "POST",
          headers: forwardHeaders,
          body: rawBody
        })

        const webRes = yield* Effect.promise(() => progressiveSubWeb.handler(webReq))
        const resBody = yield* Effect.promise(() => webRes.arrayBuffer())
        const resHeaders: Record<string, string> = {
          ...corsHeadersFor(originHeader)
        }
        webRes.headers.forEach((v, k) => {
          resHeaders[k] = v
        })

        return HttpServerResponse.uint8Array(new Uint8Array(resBody), {
          status: webRes.status,
          headers: resHeaders
        })
      })

      const resolveRestGatewayAccount = (
        req: HttpServerRequest.HttpServerRequest,
        rawBodyRec: Record<string, unknown>,
        allowBridgeToken: boolean
      ): Effect.Effect<
        McpAccountContext,
        { readonly status: number; readonly error: string; readonly wwwAuthenticate?: string | undefined }
      > =>
        Effect.gen(function*() {
          const headers = toLowercaseHeaders(req)
          const origin = resolveRequestOrigin(headers)
          if (allowBridgeToken && verifySandboxBridgeToken(req)) {
            const accountId =
              typeof rawBodyRec["accountId"] === "string" ? rawBodyRec["accountId"].trim() : ""
            if (accountId.length === 0) {
              return yield* Effect.fail({
                status: 400,
                error: "accountId is required for bridge-authenticated gateway requests"
              })
            }
            return {
              accountId,
              kind: "person" as const,
              label: accountId,
              sessionId: `sandbox_${accountId}`,
              scopes: ALL_MCP_SCOPES,
              origin
            }
          }
          const authRes = yield* authenticateMcpHttpRequest({
            auth,
            headers,
            httpMethod: "POST",
            origin,
            mcpMethod: "tools/call",
            mcpTarget: "search",
            isSessionRevoked
          }).pipe(Effect.result)
          if (authRes._tag === "Failure") {
            return yield* Effect.fail({
              status: authRes.failure.status,
              error: authRes.failure.errorDescription,
              wwwAuthenticate: authRes.failure.wwwAuthenticate
            })
          }
          return authRes.success
        })

      const makeGatewayRestHandler = (
        op: "skills" | "search" | "describe" | "call" | "execute" | "resume" | "resource",
        allowBridgeToken: boolean
      ) =>
        Effect.gen(function*() {
          const req = yield* HttpServerRequest.HttpServerRequest
          const rawUnknown = yield* req.json.pipe(Effect.orElseSucceed(() => ({})))
          const bodyRec: Record<string, unknown> =
            rawUnknown && typeof rawUnknown === "object" && !Array.isArray(rawUnknown)
              ? { ...(rawUnknown as Record<string, unknown>) }
              : {}

          // Normalize camelCase projectId -> project_id so both CLI & internal bridge payloads work seamlessly
          if (bodyRec["project_id"] === undefined && typeof bodyRec["projectId"] === "string") {
            bodyRec["project_id"] = bodyRec["projectId"]
          }

          const acctRes = yield* resolveRestGatewayAccount(req, bodyRec, allowBridgeToken).pipe(
            Effect.result
          )
          if (acctRes._tag === "Failure") {
            return yield* makeJsonResp(
              { error: acctRes.failure.error },
              acctRes.failure.status,
              acctRes.failure.wwwAuthenticate
                ? { "www-authenticate": acctRes.failure.wwwAuthenticate }
                : undefined
            )
          }
          const account = acctRes.success

          const runOp = (): Effect.Effect<unknown, McpGatewayError> => {
            if (op === "skills") {
              return Schema.decodeUnknownEffect(GatewaySkillsInputSchema)(bodyRec).pipe(
                Effect.mapError((e) => new McpGatewayError(`Validation error: ${String(e)}`)),
                Effect.flatMap((p) => progressiveGatewayService.skills(account, p))
              )
            }
            if (op === "search") {
              return Schema.decodeUnknownEffect(GatewaySearchInputSchema)(bodyRec).pipe(
                Effect.mapError((e) => new McpGatewayError(`Validation error: ${String(e)}`)),
                Effect.flatMap((p) => progressiveGatewayService.search(account, p))
              )
            }
            if (op === "describe") {
              return Schema.decodeUnknownEffect(GatewayDescribeInputSchema)(bodyRec).pipe(
                Effect.mapError((e) => new McpGatewayError(`Validation error: ${String(e)}`)),
                Effect.flatMap((p) => progressiveGatewayService.describe(account, p))
              )
            }
            if (op === "call") {
              return Schema.decodeUnknownEffect(GatewayCallInputSchema)(bodyRec).pipe(
                Effect.mapError((e) => new McpGatewayError(`Validation error: ${String(e)}`)),
                Effect.flatMap((p) => progressiveGatewayService.call(account, p))
              )
            }
            if (op === "execute") {
              return Schema.decodeUnknownEffect(GatewayExecuteInputSchema)(bodyRec).pipe(
                Effect.mapError((e) => new McpGatewayError(`Validation error: ${String(e)}`)),
                Effect.flatMap((p) => progressiveGatewayService.execute(account, p))
              )
            }
            if (op === "resume") {
              return Schema.decodeUnknownEffect(GatewayResumeInputSchema)(bodyRec).pipe(
                Effect.mapError((e) => new McpGatewayError(`Validation error: ${String(e)}`)),
                Effect.flatMap((p) => progressiveGatewayService.resume(account, p))
              )
            }
            return Schema.decodeUnknownEffect(GatewayResourceBodySchema)(bodyRec).pipe(
              Effect.mapError((e) => new McpGatewayError(`Validation error: ${String(e)}`)),
              Effect.flatMap((p) =>
                progressiveGatewayService.readResource(
                  account,
                  p.uri,
                  p.project_id ?? p.projectId
                )
              )
            )
          }

          const res = yield* runOp().pipe(Effect.result)
          if (res._tag === "Failure") {
            return yield* makeJsonResp({ error: res.failure.message }, 400, { "cache-control": "no-store" })
          }
          return yield* makeJsonResp(res.success, 200, { "cache-control": "no-store" })
        })

      const inboundWebhookHandler = Effect.gen(function*() {
        const req = yield* HttpServerRequest.HttpServerRequest
        const params = yield* HttpRouter.params
        const subscriptionId = (params["subscriptionId"] ?? "").trim()
        const subMeta = yield* eventsService.getSubscriptionSecret(subscriptionId)
        if (!subMeta) {
          return yield* makeJsonResp({ error: "Unknown event subscription" }, 404)
        }
        const rawBody = yield* req.text.pipe(Effect.orElseSucceed(() => ""))
        const sigHeader = req.headers["x-mcp-signature-256"]
        const verified = verifyWebhookSignature({
          secret: subMeta.secret,
          signatureHeader: sigHeader,
          rawBody
        })
        if (!verified) {
          return yield* makeJsonResp({ error: "Invalid webhook signature" }, 401)
        }
        let parsed: Record<string, unknown> = {}
        try {
          parsed = JSON.parse(rawBody) as Record<string, unknown>
        } catch {
          return yield* makeJsonResp({ error: "Invalid JSON webhook payload" }, 400)
        }
        const eventType =
          typeof parsed["eventType"] === "string" && parsed["eventType"].trim().length > 0
            ? parsed["eventType"].trim()
            : "webhook.received"
        const eventId = req.headers["x-mcp-event-id"]
        const published = yield* eventsService.publishEvent({
          accountId: subMeta.accountId,
          eventType,
          payload:
            typeof parsed["payload"] === "object" && parsed["payload"] !== null && !Array.isArray(parsed["payload"])
              ? (parsed["payload"] as Record<string, unknown>)
              : parsed,
          idempotencyKey: eventId,
          deliverWebhooks: false
        })
        return yield* makeJsonResp(
          { ok: true, eventId: published.event.id, deduplicated: published.deduplicated },
          202
        )
      })

      return [
        HttpRouter.route("GET", "/.well-known/oauth-protected-resource", prmHandler),
        HttpRouter.route("GET", "/.well-known/oauth-protected-resource/mcp", prmHandler),
        HttpRouter.route("GET", "/.well-known/oauth-protected-resource/mcp/gateway", prmGatewayHandler),
        HttpRouter.route("GET", "/.well-known/oauth-client.json", cimdHandler),
        HttpRouter.route("POST", "/api/mcp/events/webhook/:subscriptionId", inboundWebhookHandler),
        HttpRouter.route("OPTIONS", "/mcp", optionsHandler),
        HttpRouter.route("GET", "/mcp", methodNotAllowedHandler),
        HttpRouter.route("DELETE", "/mcp", methodNotAllowedHandler),
        HttpRouter.route("POST", "/mcp", postMcpHandler),
        HttpRouter.route("OPTIONS", "/mcp/gateway", optionsHandler),
        HttpRouter.route("GET", "/mcp/gateway", methodNotAllowedHandler),
        HttpRouter.route("DELETE", "/mcp/gateway", methodNotAllowedHandler),
        HttpRouter.route("POST", "/mcp/gateway", postProgressiveMcpHandler),
        HttpRouter.route("POST", "/api/mcp/gateway/skills", makeGatewayRestHandler("skills", false)),
        HttpRouter.route("POST", "/api/mcp/gateway/search", makeGatewayRestHandler("search", false)),
        HttpRouter.route("POST", "/api/mcp/gateway/describe", makeGatewayRestHandler("describe", false)),
        HttpRouter.route("POST", "/api/mcp/gateway/call", makeGatewayRestHandler("call", false)),
        HttpRouter.route("POST", "/api/mcp/gateway/execute", makeGatewayRestHandler("execute", false)),
        HttpRouter.route("POST", "/api/mcp/gateway/resume", makeGatewayRestHandler("resume", false)),
        HttpRouter.route("POST", "/api/mcp/gateway/resource", makeGatewayRestHandler("resource", false)),
        HttpRouter.route("POST", "/api/internal/mcp/gateway/skills", makeGatewayRestHandler("skills", true)),
        HttpRouter.route("POST", "/api/internal/mcp/gateway/search", makeGatewayRestHandler("search", true)),
        HttpRouter.route("POST", "/api/internal/mcp/gateway/describe", makeGatewayRestHandler("describe", true)),
        HttpRouter.route("POST", "/api/internal/mcp/gateway/call", makeGatewayRestHandler("call", true)),
        HttpRouter.route("POST", "/api/internal/mcp/gateway/execute", makeGatewayRestHandler("execute", true)),
        HttpRouter.route("POST", "/api/internal/mcp/gateway/resume", makeGatewayRestHandler("resume", true)),
        HttpRouter.route("POST", "/api/internal/mcp/gateway/resource", makeGatewayRestHandler("resource", true))
      ]
    })
  )

export const McpHttpRoutes = makeMcpHttpRoutes()
