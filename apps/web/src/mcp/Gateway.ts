import { Clock, Context, Data, Duration, Effect, Layer, Schedule } from "effect"
import { McpClient, McpClientError, McpProtocol, type McpSchema } from "effect/ai"
import { HttpClient } from "effect/http"
import { makeX402ClearingBroker } from "@openagentsinc/agent/clearing/x402Broker.ts"
import {
  ConnectorMultiAccountState,
  extractRequestedAccountProfileHeader,
  isPluginAccountSwitchHeader,
  PluginAccountBrokerError,
  type PluginAccountBrokerShape,
  type X402TurnSpendTracker
} from "@openagentsinc/agent/sandbox/pluginAccountBroker.ts"
import { scrubMcpOutputAndErrorFrame } from "@openagentsinc/agent/sandbox/secretScrubber.ts"
import type {
  CapabilityClearingHandler,
  PluginGrantRecord
} from "@openagentsinc/shared/plugin-vnext.ts"
import { isToolAllowedForMemberRole } from "@openagentsinc/shared/scoped-connectors.ts"
import { McpCacheStore, type McpCacheHint } from "./CacheStore.ts"
import {
  McpCredentialVault,
  type McpConnectorRecord,
  type VaultError
} from "./CredentialVault.ts"
import { executePluginUpstreamRelayEffect } from "./GatewayClearingHelpers.ts"
import { McpOAuthClient, type McpOAuthClientError } from "./OAuthClient.ts"
import { parseWwwAuthenticateBearer } from "./OAuthPolicy.ts"
import {
  validateInputAgainstSchema,
  validateOutputAgainstSchema
} from "./OutputSchemaValidator.ts"
import { withMcpSpan } from "./Telemetry.ts"

/**
 * Pure Effect Project Connector `McpGateway` (`effect@4.1.7` `McpClient` + `PLG-02` `/mcp/up` relay).
 */

export class McpGatewayError extends Data.TaggedError("McpGatewayError")<{
  readonly connectorId?: string | undefined
  readonly status: number
  readonly message: string
  readonly code?: string | undefined
  readonly diagnostics?: ReadonlyArray<string> | undefined
}> {}

export type CircuitBreakerState = "closed" | "open" | "half_open"

export interface GatewayConnectorHealth {
  readonly connectorId: string
  readonly state: CircuitBreakerState
  readonly consecutiveFailures: number
  readonly totalFailures: number
  readonly totalSuccesses: number
  readonly lastError?: string | undefined
  readonly lastFailureAtMs?: number | undefined
  readonly lastSuccessAtMs?: number | undefined
  readonly openedAtMs?: number | undefined
  readonly nextProbeAtMs?: number | undefined
}

export interface McpCircuitBreakerConfig {
  readonly failureThreshold?: number | undefined
  readonly cooldownMs?: number | undefined
}

export interface McpReadRetryConfig {
  readonly maxRetries?: number | undefined
  readonly baseDelayMs?: number | undefined
  readonly maxDelayMs?: number | undefined
}

export interface McpGatewayConfig {
  readonly circuitBreaker?: McpCircuitBreakerConfig | undefined
  readonly readRetry?: McpReadRetryConfig | undefined
  readonly clearingHandler?: CapabilityClearingHandler | undefined
  readonly spendTracker?: X402TurnSpendTracker | undefined
  readonly accountBroker?: PluginAccountBrokerShape | undefined
}

export interface GatewayAuthRequiredOutcome {
  readonly status: "auth_required"
  readonly connectorId: string
  readonly connectorName: string
  readonly authorizeUrl: string
  readonly state: string
  readonly issuer: string
  readonly resourceUri: string
  readonly scopes: ReadonlyArray<string>
  readonly reason: string
}

export interface GatewayToolDescriptor {
  readonly connectorId: string
  readonly connectorName: string
  readonly qualifiedName: string
  readonly name: string
  readonly description?: string | undefined
  readonly inputSchema: unknown
  readonly outputSchema?: unknown
  readonly annotations?: unknown
  readonly protocolVersion: string
}

export interface GatewayListToolsResult {
  readonly tools: ReadonlyArray<GatewayToolDescriptor>
  readonly fromCache: boolean
  readonly authRequired: ReadonlyArray<GatewayAuthRequiredOutcome>
  readonly errors: ReadonlyArray<{ readonly connectorId: string; readonly message: string }>
}

export interface GatewaySkillDescriptor {
  readonly connectorId: string
  readonly connectorName: string
  readonly uri: string
  readonly name: string
  readonly description: string
  readonly fileCount: number
}

export interface GatewayListSkillsResult {
  readonly skills: ReadonlyArray<GatewaySkillDescriptor>
  readonly authRequired: ReadonlyArray<GatewayAuthRequiredOutcome>
  readonly errors: ReadonlyArray<{ readonly connectorId: string; readonly message: string }>
}

export type GatewayCallToolOutcome =
  | {
      readonly status: "complete"
      readonly connectorId: string
      readonly toolName: string
      readonly protocolVersion: string
      readonly result: McpSchema.CallToolResult
    }
  | {
      readonly status: "input_required"
      readonly connectorId: string
      readonly toolName: string
      readonly inputRequests?: Readonly<Record<string, unknown>> | undefined
      readonly requestState?: string | undefined
    }
  | GatewayAuthRequiredOutcome

export interface GatewayCallToolInput {
  readonly accountId: string
  readonly projectId: string
  readonly connectorId: string
  readonly toolName: string
  readonly arguments?: Readonly<Record<string, unknown>> | undefined
  readonly inputResponses?: Readonly<Record<string, McpSchema.McpInputResponse>> | undefined
  readonly requestState?: string | undefined
  readonly publicOrigin: string
  readonly capabilities?: McpClient.InputCapabilities | undefined
  readonly timeoutMs?: number | undefined
  readonly idempotencyKey?: string | undefined
  readonly callerRole?: string | undefined
  readonly accountProfile?: string | undefined
  readonly turnId?: string | undefined
}

export interface GatewayRelayPluginUpstreamInput {
  readonly accountId: string
  readonly projectId: string
  readonly pluginId: string
  readonly method: "GET" | "POST" | "DELETE"
  readonly rawBody?: string | Uint8Array | undefined
  readonly headers?: Readonly<Record<string, string | undefined>> | undefined
  readonly publicOrigin: string
  readonly turnId?: string | undefined
}

export interface GatewayRelayPluginUpstreamResult {
  readonly status: number
  readonly headers: Readonly<Record<string, string>>
  readonly body: string
}

export interface McpGatewayApi {
  readonly listProjectTools: (options: {
    readonly accountId: string
    readonly projectId: string
    readonly publicOrigin: string
    readonly connectorId?: string | undefined
    readonly query?: string | undefined
    readonly bypassCache?: boolean | undefined
    readonly callerRole?: string | undefined
  }) => Effect.Effect<GatewayListToolsResult, McpGatewayError>
  readonly callConnectorTool: (
    input: GatewayCallToolInput
  ) => Effect.Effect<GatewayCallToolOutcome, McpGatewayError>
  readonly listProjectSkills: (options: {
    readonly accountId: string
    readonly projectId: string
    readonly publicOrigin: string
    readonly connectorId?: string | undefined
  }) => Effect.Effect<GatewayListSkillsResult, McpGatewayError>
  readonly readConnectorSkill: (options: {
    readonly accountId: string
    readonly projectId: string
    readonly connectorId: string
    readonly skillUri: string
    readonly fileUri?: string | undefined
    readonly publicOrigin: string
  }) => Effect.Effect<
    | { readonly status: "ok"; readonly contents: McpSchema.ReadResourceResult["contents"] }
    | GatewayAuthRequiredOutcome,
    McpGatewayError
  >
  readonly readConnectorResource: (options: {
    readonly accountId: string
    readonly projectId: string
    readonly connectorId: string
    readonly uri: string
    readonly publicOrigin: string
  }) => Effect.Effect<
    | { readonly status: "ok"; readonly contents: McpSchema.ReadResourceResult["contents"] }
    | GatewayAuthRequiredOutcome,
    McpGatewayError
  >
  readonly getConnectorHealth: (
    accountId: string,
    projectId: string,
    connectorId: string
  ) => Effect.Effect<GatewayConnectorHealth>
  readonly listProjectConnectorHealth: (
    accountId: string,
    projectId: string
  ) => Effect.Effect<ReadonlyArray<GatewayConnectorHealth>>
  readonly probeConnectorHealth: (options: {
    readonly accountId: string
    readonly projectId: string
    readonly connectorId: string
    readonly publicOrigin: string
  }) => Effect.Effect<GatewayConnectorHealth, McpGatewayError>
  readonly setPluginGrant: (grant: PluginGrantRecord) => Effect.Effect<void>
  readonly switchConnectorAccountProfile: (options: {
    readonly accountId: string
    readonly projectId: string
    readonly connectorId: string
    readonly profileId: string
    readonly secretValue?: string | undefined
    readonly headerName?: string | undefined
  }) => Effect.Effect<{ readonly connectorId: string; readonly activeProfileId: string }, McpGatewayError>
  readonly relayPluginUpstream: (
    input: GatewayRelayPluginUpstreamInput
  ) => Effect.Effect<GatewayRelayPluginUpstreamResult, McpGatewayError>
}

interface CircuitBreakerEntry {
  state: CircuitBreakerState
  consecutiveFailures: number
  totalFailures: number
  totalSuccesses: number
  lastError: string | undefined
  lastFailureAtMs: number | undefined
  lastSuccessAtMs: number | undefined
  openedAtMs: number | undefined
  halfOpenInFlight: boolean
}

const DEFAULT_CB_FAILURE_THRESHOLD = 3
const DEFAULT_CB_COOLDOWN_MS = 30_000
const DEFAULT_READ_MAX_RETRIES = 2
const DEFAULT_READ_BASE_DELAY_MS = 100
const DEFAULT_READ_MAX_DELAY_MS = 2_000

const isHttpAuthChallenge = (
  err: unknown
): { readonly status: 401 | 403; readonly wwwAuthenticate?: string | undefined } | null => {
  if (!McpClientError.isMcpClientError(err) || err.reason._tag !== "HttpError") return null
  if (err.reason.status === 401 || err.reason.status === 403) {
    return { status: err.reason.status, wwwAuthenticate: err.reason.wwwAuthenticate }
  }
  return null
}

/**
 * Classifies transient transport / timeout / 5xx / 429 failures that are eligible for
 * bounded idempotent-read retries and count toward the per-connector circuit breaker.
 */
export const isTransientMcpFailure = (err: unknown): boolean => {
  if (!McpClientError.isMcpClientError(err)) return false
  const tag = err.reason._tag
  if (tag === "TransportError" || tag === "TimeoutError" || tag === "ClosedError") return true
  if (tag === "HttpError") {
    const status = err.reason.status
    return status >= 500 || status === 429 || status === 408
  }
  return false
}

const shouldFallbackTo2025 = (err: unknown): boolean => {
  if (!McpClientError.isMcpClientError(err)) return false
  if (err.reason._tag === "HttpError") {
    return err.reason.status === 400 || err.reason.status === 404 || err.reason.status === 405
  }
  return err.reason._tag === "ProtocolError" || err.reason._tag === "UnsupportedError"
}

const matchesToolQuery = (tool: GatewayToolDescriptor, query: string): boolean => {
  const q = query.trim().toLowerCase()
  if (q.length === 0) return true
  const haystack = `${tool.connectorId} ${tool.connectorName} ${tool.name} ${tool.description ?? ""}`.toLowerCase()
  return q.split(/\s+/).every((term) => haystack.includes(term))
}

const makeCircuitKey = (accountId: string, projectId: string, connectorId: string): string =>
  `${accountId.trim()}\0${projectId.trim()}\0${connectorId.trim()}`

const isToolReadOnly = (tool: McpSchema.Tool): boolean => tool.annotations?.readOnlyHint === true

const mapToolToDescriptor = (
  connector: McpConnectorRecord,
  tool: McpSchema.Tool,
  protocolVersion: string
): GatewayToolDescriptor => ({
  connectorId: connector.id,
  connectorName: connector.name,
  qualifiedName: `${connector.id}__${tool.name}`,
  name: tool.name,
  ...(tool.description !== undefined ? { description: tool.description } : {}),
  inputSchema: tool.inputSchema,
  ...(tool.outputSchema !== undefined ? { outputSchema: tool.outputSchema } : {}),
  ...(tool.annotations !== undefined ? { annotations: tool.annotations } : {}),
  protocolVersion
})

export class McpGateway extends Context.Service<McpGateway, McpGatewayApi>()(
  "openagents/mcp/Gateway"
) {
  static readonly layerWithConfig = (config?: McpGatewayConfig) =>
    Layer.effect(
      McpGateway,
      Effect.gen(function*() {
        const http = yield* HttpClient.HttpClient
        const vault = yield* McpCredentialVault
        const oauth = yield* McpOAuthClient
        const cache = yield* McpCacheStore

        const failureThreshold = Math.max(1, Math.floor(config?.circuitBreaker?.failureThreshold ?? DEFAULT_CB_FAILURE_THRESHOLD))
        const cooldownMs = Math.max(100, Math.floor(config?.circuitBreaker?.cooldownMs ?? DEFAULT_CB_COOLDOWN_MS))
        const readMaxRetries = Math.max(0, Math.floor(config?.readRetry?.maxRetries ?? DEFAULT_READ_MAX_RETRIES))
        const readBaseDelayMs = Math.max(1, Math.floor(config?.readRetry?.baseDelayMs ?? DEFAULT_READ_BASE_DELAY_MS))
        const readMaxDelayMs = Math.max(readBaseDelayMs, Math.floor(config?.readRetry?.maxDelayMs ?? DEFAULT_READ_MAX_DELAY_MS))

        const readRetrySchedule = Schedule.min([
          Schedule.exponential(Duration.millis(readBaseDelayMs)),
          Schedule.spaced(Duration.millis(readMaxDelayMs))
        ])

        const breakers = new Map<string, CircuitBreakerEntry>()
        const clearingHandler =
          config?.clearingHandler ?? makeX402ClearingBroker({ mode: "pro" })
        const multiAccount = new ConnectorMultiAccountState({
          spendTracker: config?.spendTracker,
          accountBroker: config?.accountBroker,
          clearingHandler
        })

        const mapVaultToGateway =
          (connectorId?: string | undefined) =>
          (err: VaultError): McpGatewayError =>
            new McpGatewayError({
              ...(connectorId !== undefined ? { connectorId } : {}),
              status: err.reason === "persistence" ? 503 : 500,
              code: err.reason,
              message: err.message
            })

        const loadRequiredConnector = (
          accountId: string,
          projectId: string,
          connectorId: string,
          requireEnabled = false
        ): Effect.Effect<McpConnectorRecord, McpGatewayError> =>
          Effect.gen(function*() {
            const connector = yield* vault.getConnector(accountId, projectId, connectorId).pipe(Effect.mapError(mapVaultToGateway(connectorId)))
            if (!connector) {
              return yield* Effect.fail(new McpGatewayError({ connectorId, status: 404, code: "not_found", message: `MCP connector '${connectorId}' not found` }))
            }
            if (requireEnabled && !connector.enabled) {
              return yield* Effect.fail(new McpGatewayError({ connectorId, status: 403, code: "disabled", message: `MCP connector '${connectorId}' is disabled` }))
            }
            return connector
          })

        const collectScrubSecretsForConnector = (
          connector: McpConnectorRecord,
          activeToken?: string | undefined
        ): Effect.Effect<ReadonlyArray<string>> =>
          Effect.gen(function*() {
            const bearer =
              connector.authMode === "bearer"
                ? yield* vault
                    .getConnectorBearerToken(connector)
                    .pipe(Effect.orElseSucceed(() => undefined))
                : undefined
            const cKey = makeCircuitKey(connector.accountId, connector.projectId, connector.id)
            return multiAccount.collectSecrets(cKey, [activeToken, bearer])
          })

        const getOrCreateBreaker = (key: string): CircuitBreakerEntry => {
          let entry = breakers.get(key)
          if (!entry) {
            entry = {
              state: "closed",
              consecutiveFailures: 0,
              totalFailures: 0,
              totalSuccesses: 0,
              lastError: undefined,
              lastFailureAtMs: undefined,
              lastSuccessAtMs: undefined,
              openedAtMs: undefined,
              halfOpenInFlight: false
            }
            breakers.set(key, entry)
          }
          return entry
        }

        const snapshotBreakerHealth = (
          key: string,
          connectorId: string,
          nowMs: number
        ): GatewayConnectorHealth => {
          const entry = breakers.get(key)
          if (!entry) {
            return {
              connectorId,
              state: "closed",
              consecutiveFailures: 0,
              totalFailures: 0,
              totalSuccesses: 0
            }
          }
          let effectiveState: CircuitBreakerState = entry.state
          let nextProbeAtMs: number | undefined
          if (entry.state === "open" && entry.openedAtMs !== undefined) {
            nextProbeAtMs = entry.openedAtMs + cooldownMs
            if (nowMs >= nextProbeAtMs) effectiveState = "half_open"
          }
          return {
            connectorId,
            state: effectiveState,
            consecutiveFailures: entry.consecutiveFailures,
            totalFailures: entry.totalFailures,
            totalSuccesses: entry.totalSuccesses,
            ...(entry.lastError !== undefined ? { lastError: entry.lastError } : {}),
            ...(entry.lastFailureAtMs !== undefined ? { lastFailureAtMs: entry.lastFailureAtMs } : {}),
            ...(entry.lastSuccessAtMs !== undefined ? { lastSuccessAtMs: entry.lastSuccessAtMs } : {}),
            ...(entry.openedAtMs !== undefined ? { openedAtMs: entry.openedAtMs } : {}),
            ...(nextProbeAtMs !== undefined ? { nextProbeAtMs } : {})
          }
        }

        const acquireCircuitPermit = (
          connector: McpConnectorRecord
        ): Effect.Effect<{ readonly key: string; readonly isHalfOpenProbe: boolean }, McpGatewayError> =>
          Effect.gen(function*() {
            const key = makeCircuitKey(connector.accountId, connector.projectId, connector.id)
            const entry = getOrCreateBreaker(key)
            const nowMs = yield* Clock.currentTimeMillis

            if (entry.state === "open") {
              const probeAt = (entry.openedAtMs ?? nowMs) + cooldownMs
              if (nowMs < probeAt) {
                const remainingMs = Math.max(1, probeAt - nowMs)
                return yield* Effect.fail(
                  new McpGatewayError({
                    connectorId: connector.id,
                    status: 503,
                    code: "circuit_open",
                    message: `Circuit breaker is open for MCP connector '${connector.id}' after ${entry.consecutiveFailures} consecutive failures (next probe in ${remainingMs}ms)`
                  })
                )
              }
              entry.state = "half_open"
              entry.halfOpenInFlight = true
              return { key, isHalfOpenProbe: true }
            }

            if (entry.state === "half_open") {
              if (entry.halfOpenInFlight) {
                return yield* Effect.fail(
                  new McpGatewayError({
                    connectorId: connector.id,
                    status: 503,
                    code: "circuit_open",
                    message: `Circuit breaker half-open health probe already in flight for MCP connector '${connector.id}'`
                  })
                )
              }
              entry.halfOpenInFlight = true
              return { key, isHalfOpenProbe: true }
            }

            return { key, isHalfOpenProbe: false }
          })

        const recordBreakerSuccess = (key: string): Effect.Effect<void> =>
          Effect.gen(function*() {
            const nowMs = yield* Clock.currentTimeMillis
            const entry = getOrCreateBreaker(key)
            entry.state = "closed"
            entry.consecutiveFailures = 0
            entry.totalSuccesses += 1
            entry.lastSuccessAtMs = nowMs
            entry.openedAtMs = undefined
            entry.halfOpenInFlight = false
          })

        const recordBreakerTransientFailure = (
          key: string,
          message: string,
          isHalfOpenProbe: boolean
        ): Effect.Effect<void> =>
          Effect.gen(function*() {
            const nowMs = yield* Clock.currentTimeMillis
            const entry = getOrCreateBreaker(key)
            entry.consecutiveFailures += 1
            entry.totalFailures += 1
            entry.lastFailureAtMs = nowMs
            entry.lastError = message
            entry.halfOpenInFlight = false
            if (isHalfOpenProbe || entry.consecutiveFailures >= failureThreshold) {
              entry.state = "open"
              entry.openedAtMs = nowMs
            }
          })

        const releaseHalfOpenOnNonTransient = (key: string, isHalfOpenProbe: boolean): void => {
          if (!isHalfOpenProbe) return
          const entry = breakers.get(key)
          if (!entry) return
          entry.state = "closed"
          entry.consecutiveFailures = 0
          entry.openedAtMs = undefined
          entry.halfOpenInFlight = false
        }

        const restoreHalfOpenOnInterrupt = (key: string, isHalfOpenProbe: boolean): void => {
          if (!isHalfOpenProbe) return
          const entry = breakers.get(key)
          if (!entry) return
          entry.halfOpenInFlight = false
          entry.state = "open"
        }

        const buildHeadersForConnector = (
          connector: McpConnectorRecord,
          accessToken?: string | undefined,
          extraHeaders?: Readonly<Record<string, string>> | undefined,
          requestedProfileId?: string | undefined
        ): Effect.Effect<Record<string, string>, VaultError | McpGatewayError> =>
          Effect.gen(function*() {
            const headers: Record<string, string> = { ...connector.customHeaders }
            for (const [hk, hv] of Object.entries(extraHeaders ?? {})) {
              if (!isPluginAccountSwitchHeader(hk)) headers[hk] = hv
            }
            const cKey = makeCircuitKey(connector.accountId, connector.projectId, connector.id)
            const profileOutcome = yield* Effect.try({
              try: () =>
                multiAccount.applyProfileHeaders({
                  scopeKey: cKey,
                  connectorId: connector.id,
                  connectorUrl: connector.url,
                  baseHeaders: headers,
                  requestedProfileId
                }),
              catch: (err) =>
                new McpGatewayError({
                  connectorId: connector.id,
                  status: 403,
                  code:
                    err instanceof PluginAccountBrokerError && err.code === "unknown_account_profile"
                      ? "unknown_account_profile"
                      : "account_profile_denied",
                  message: err instanceof Error ? err.message : String(err)
                })
            })
            if (profileOutcome.applied) return headers
            if (accessToken && accessToken.length > 0) {
              headers["authorization"] = `Bearer ${accessToken}`
            } else if (connector.authMode === "bearer") {
              const bearer = yield* vault.getConnectorBearerToken(connector)
              if (bearer) headers["authorization"] = `Bearer ${bearer}`
            }
            return headers
          })

        const resolveInitialAccessToken = (
          connector: McpConnectorRecord
        ): Effect.Effect<string | undefined> =>
          Effect.gen(function*() {
            if (connector.authMode !== "oauth" || !connector.lastIssuer) return undefined
            const stored = yield* vault
              .getToken({
                accountId: connector.accountId,
                projectId: connector.projectId,
                asIssuer: connector.lastIssuer,
                resourceUri: connector.url
              })
              .pipe(Effect.orElseSucceed(() => null))
            return stored?.accessToken
          })

        const withConnectedClient = <A>(options: {
          readonly connector: McpConnectorRecord
          readonly headers: Readonly<Record<string, string>>
          readonly capabilities?: McpClient.InputCapabilities | undefined
          readonly run: (client: McpClient.McpClient) => Effect.Effect<A, McpClientError.McpClientError>
        }): Effect.Effect<A, McpClientError.McpClientError> => {
          const runWithProtocol = (
            protocol: typeof McpProtocol.v2026_07_28 | typeof McpProtocol.v2025_11_25
          ) =>
            Effect.scoped(
              Effect.gen(function*() {
                const transport = yield* McpClient.http({
                  url: options.connector.url,
                  protocol,
                  headers: options.headers
                }).pipe(Effect.provideService(HttpClient.HttpClient, http))
                const client = yield* McpClient.make({
                  name: "openagents-mcp-gateway",
                  version: "2.0.0",
                  ...(protocol.protocolVersion === "2026-07-28"
                    ? {
                        extensions: { skills: true },
                        ...(options.capabilities !== undefined
                          ? { capabilities: options.capabilities }
                          : {})
                      }
                    : {})
                }).pipe(Effect.provideService(McpClient.Transport, transport))
                return yield* options.run(client)
              })
            )

          return runWithProtocol(McpProtocol.v2026_07_28).pipe(
            Effect.catch((err) => {
              if (
                options.connector.protocolPreference === "auto" &&
                shouldFallbackTo2025(err) &&
                !isHttpAuthChallenge(err)
              ) {
                return runWithProtocol(McpProtocol.v2025_11_25)
              }
              return Effect.fail(err)
            })
          )
        }

        const executeWithOAuthRetry = <A>(options: {
          readonly connector: McpConnectorRecord
          readonly publicOrigin: string
          readonly capabilities?: McpClient.InputCapabilities | undefined
          readonly extraHeaders?: Readonly<Record<string, string>> | undefined
          readonly run: (client: McpClient.McpClient) => Effect.Effect<A, McpClientError.McpClientError>
        }): Effect.Effect<
          | { readonly _tag: "Ok"; readonly value: A }
          | { readonly _tag: "AuthRequired"; readonly auth: GatewayAuthRequiredOutcome },
          McpClientError.McpClientError | McpGatewayError
        > =>
          Effect.gen(function*() {
            const requestedProfile = extractRequestedAccountProfileHeader(options.extraHeaders)
            const initialToken = yield* resolveInitialAccessToken(options.connector)
            const initialHeaders = yield* buildHeadersForConnector(
              options.connector,
              initialToken,
              options.extraHeaders,
              requestedProfile
            ).pipe(
              Effect.mapError((err) =>
                err instanceof McpGatewayError ? err : mapVaultToGateway(options.connector.id)(err)
              )
            )

            const firstAttempt = yield* withConnectedClient({
              connector: options.connector,
              headers: initialHeaders,
              capabilities: options.capabilities,
              run: options.run
            }).pipe(Effect.result)

            if (firstAttempt._tag === "Success") {
              return { _tag: "Ok" as const, value: firstAttempt.success }
            }

            const authChallenge = isHttpAuthChallenge(firstAttempt.failure)
            if (!authChallenge || options.connector.authMode !== "oauth") {
              return yield* Effect.fail(firstAttempt.failure)
            }

            const parsedChallenge = parseWwwAuthenticateBearer(authChallenge.wwwAuthenticate)
            const tokenDecision = yield* oauth
              .resolveAccessToken({
                accountId: options.connector.accountId,
                projectId: options.connector.projectId,
                connectorId: options.connector.id,
                resourceUrl: options.connector.url,
                publicOrigin: options.publicOrigin,
                wwwAuthenticate: authChallenge.wwwAuthenticate,
                preconfiguredClientId: options.connector.clientId,
                requiredScopes: parsedChallenge?.scopes,
                forceDiscover: authChallenge.status === 401
              })
              .pipe(
                Effect.mapError(
                  (err: McpOAuthClientError) =>
                    new McpGatewayError({
                      connectorId: options.connector.id,
                      status: authChallenge.status,
                      message: "message" in err ? err.message : String(err)
                    })
                )
              )

            if (tokenDecision.status === "auth_required") {
              return {
                _tag: "AuthRequired" as const,
                auth: {
                  status: "auth_required" as const,
                  connectorId: options.connector.id,
                  connectorName: options.connector.name,
                  authorizeUrl: tokenDecision.authorizeUrl,
                  state: tokenDecision.state,
                  issuer: tokenDecision.issuer,
                  resourceUri: tokenDecision.resourceUri,
                  scopes: tokenDecision.scopes,
                  reason: tokenDecision.reason
                }
              }
            }

            const retryHeaders = yield* buildHeadersForConnector(
              options.connector,
              tokenDecision.accessToken,
              options.extraHeaders,
              requestedProfile
            ).pipe(
              Effect.mapError((err) =>
                err instanceof McpGatewayError ? err : mapVaultToGateway(options.connector.id)(err)
              )
            )

            const retryAttempt = yield* withConnectedClient({
              connector: options.connector,
              headers: retryHeaders,
              capabilities: options.capabilities,
              run: options.run
            }).pipe(Effect.result)

            if (retryAttempt._tag === "Success") {
              return { _tag: "Ok" as const, value: retryAttempt.success }
            }

            const secondChallenge = isHttpAuthChallenge(retryAttempt.failure)
            if (secondChallenge) {
              const started = yield* oauth
                .startAuthorization({
                  accountId: options.connector.accountId,
                  projectId: options.connector.projectId,
                  connectorId: options.connector.id,
                  resourceUrl: options.connector.url,
                  publicOrigin: options.publicOrigin,
                  wwwAuthenticate: secondChallenge.wwwAuthenticate,
                  preconfiguredClientId: options.connector.clientId
                })
                .pipe(
                  Effect.mapError(
                    (err: McpOAuthClientError) =>
                      new McpGatewayError({
                        connectorId: options.connector.id,
                        status: secondChallenge.status,
                        message: "message" in err ? err.message : String(err)
                      })
                  )
                )
              return {
                _tag: "AuthRequired" as const,
                auth: {
                  status: "auth_required" as const,
                  connectorId: options.connector.id,
                  connectorName: options.connector.name,
                  authorizeUrl: started.authorizeUrl,
                  state: started.state,
                  issuer: started.issuer,
                  resourceUri: started.resourceUri,
                  scopes: started.scopes,
                  reason:
                    secondChallenge.status === 403
                      ? `Step-up scopes required: ${started.scopes.join(" ")}`
                      : "Re-authorization required after token refresh"
                }
              }
            }

            return yield* Effect.fail(retryAttempt.failure)
          })

        const executeGuarded = <A>(options: {
          readonly connector: McpConnectorRecord
          readonly publicOrigin: string
          readonly capabilities?: McpClient.InputCapabilities | undefined
          readonly extraHeaders?: Readonly<Record<string, string>> | undefined
          readonly idempotentRead: boolean
          readonly run: (client: McpClient.McpClient) => Effect.Effect<A, McpClientError.McpClientError>
        }): Effect.Effect<
          | { readonly _tag: "Ok"; readonly value: A }
          | { readonly _tag: "AuthRequired"; readonly auth: GatewayAuthRequiredOutcome },
          McpClientError.McpClientError | McpGatewayError
        > =>
          Effect.gen(function*() {
            const { key, isHalfOpenProbe } = yield* acquireCircuitPermit(options.connector)

            const baseCall = executeWithOAuthRetry({
              connector: options.connector,
              publicOrigin: options.publicOrigin,
              capabilities: options.capabilities,
              extraHeaders: options.extraHeaders,
              run: options.run
            })

            const guardedCall =
              options.idempotentRead && !isHalfOpenProbe && readMaxRetries > 0
                ? Effect.retry(baseCall, {
                    schedule: readRetrySchedule,
                    times: readMaxRetries,
                    while: isTransientMcpFailure
                  })
                : baseCall

            const res = yield* guardedCall.pipe(
              Effect.onInterrupt(() =>
                Effect.sync(() => restoreHalfOpenOnInterrupt(key, isHalfOpenProbe))
              ),
              Effect.result
            )

            if (res._tag === "Success") {
              yield* recordBreakerSuccess(key)
              return res.success
            }

            if (isTransientMcpFailure(res.failure)) {
              yield* recordBreakerTransientFailure(key, res.failure.message, isHalfOpenProbe)
            } else {
              releaseHalfOpenOnNonTransient(key, isHalfOpenProbe)
            }
            return yield* Effect.fail(res.failure)
          })

        const toolsCacheKeyFor = (connector: McpConnectorRecord, raw = false) => ({
          serverUrl: connector.url,
          principalKey: `${connector.accountId}:${connector.projectId}`,
          method: raw ? "tools/list:raw" : "tools/list"
        })

        const discoverAndCacheConnectorTools = (
          connector: McpConnectorRecord,
          publicOrigin: string
        ) =>
          Effect.gen(function*() {
            const outcome = yield* executeGuarded({
              connector,
              publicOrigin,
              idempotentRead: true,
              run: (client) =>
                client.listToolsWithCacheHint().pipe(
                  Effect.map(({ tools, cacheHint }) => ({
                    rawTools: tools,
                    descriptors: tools.map((t) => mapToolToDescriptor(connector, t, client.protocolVersion)),
                    cacheHint
                  }))
                )
            })
            if (outcome._tag === "AuthRequired") return outcome
            const hint: McpCacheHint | undefined = outcome.value.cacheHint
              ? { ttlMs: outcome.value.cacheHint.ttlMs, cacheScope: outcome.value.cacheHint.cacheScope }
              : undefined
            yield* cache.set(toolsCacheKeyFor(connector, false), outcome.value.descriptors, hint)
            yield* cache.set(toolsCacheKeyFor(connector, true), outcome.value.rawTools, hint)
            return { _tag: "Ok" as const, ...outcome.value }
          })

        const listConnectorToolsInternal = (
          connector: McpConnectorRecord,
          publicOrigin: string,
          bypassCache: boolean
        ): Effect.Effect<
          | { readonly _tag: "Ok"; readonly tools: ReadonlyArray<GatewayToolDescriptor>; readonly fromCache: boolean }
          | { readonly _tag: "AuthRequired"; readonly auth: GatewayAuthRequiredOutcome },
          McpClientError.McpClientError | McpGatewayError
        > =>
          Effect.gen(function*() {
            if (!bypassCache) {
              const cached = yield* cache.get<ReadonlyArray<GatewayToolDescriptor>>(
                toolsCacheKeyFor(connector, false)
              )
              if (cached !== undefined) {
                return { _tag: "Ok" as const, tools: cached, fromCache: true }
              }
            }
            const discovered = yield* discoverAndCacheConnectorTools(connector, publicOrigin)
            if (discovered._tag === "AuthRequired") return discovered
            return { _tag: "Ok" as const, tools: discovered.descriptors, fromCache: false }
          })

        const resolveToolDescriptor = (
          connector: McpConnectorRecord,
          toolName: string,
          publicOrigin: string
        ): Effect.Effect<
          | { readonly _tag: "Found"; readonly tool: McpSchema.Tool }
          | { readonly _tag: "AuthRequired"; readonly auth: GatewayAuthRequiredOutcome },
          McpClientError.McpClientError | McpGatewayError
        > =>
          Effect.gen(function*() {
            const cachedRaw = yield* cache.get<ReadonlyArray<McpSchema.Tool>>(
              toolsCacheKeyFor(connector, true)
            )
            if (cachedRaw !== undefined) {
              const hit = cachedRaw.find((t) => t.name === toolName)
              if (hit) return { _tag: "Found" as const, tool: hit }
            }
            const discovered = yield* discoverAndCacheConnectorTools(connector, publicOrigin)
            if (discovered._tag === "AuthRequired") return discovered
            const found = discovered.rawTools.find((t) => t.name === toolName)
            if (!found) {
              return yield* Effect.fail(
                new McpGatewayError({
                  connectorId: connector.id,
                  status: 404,
                  code: "tool_not_found",
                  message: `Tool '${toolName}' not found on connector '${connector.id}'`
                })
              )
            }
            return { _tag: "Found" as const, tool: found }
          })

        const loadTargetConnectors = (
          accountId: string,
          projectId: string,
          connectorId?: string | undefined
        ): Effect.Effect<ReadonlyArray<McpConnectorRecord>, McpGatewayError> =>
          Effect.gen(function*() {
            if (connectorId) {
              const single = yield* vault
                .getConnector(accountId, projectId, connectorId)
                .pipe(Effect.mapError(mapVaultToGateway(connectorId)))
              if (!single) {
                return yield* Effect.fail(
                  new McpGatewayError({
                    connectorId,
                    status: 404,
                    code: "not_found",
                    message: `MCP connector '${connectorId}' not found in project '${projectId}'`
                  })
                )
              }
              return single.enabled ? [single] : []
            }
            const views = yield* vault
              .listConnectors(accountId, projectId)
              .pipe(Effect.mapError(mapVaultToGateway()))
            const records: Array<McpConnectorRecord> = []
            for (const view of views) {
              if (!view.enabled) continue
              const rec = yield* vault
                .getConnector(accountId, projectId, view.id)
                .pipe(Effect.mapError(mapVaultToGateway(view.id)))
              if (rec) records.push(rec)
            }
            return records
          })

        const mapClientErrorToGateway = (
          connectorId: string,
          err: McpClientError.McpClientError | McpGatewayError
        ): McpGatewayError =>
          err instanceof McpGatewayError
            ? err
            : new McpGatewayError({
                connectorId,
                status:
                  McpClientError.isMcpClientError(err) && err.reason._tag === "HttpError"
                    ? err.reason.status
                    : 502,
                message: err.message
              })

        return McpGateway.of({
          listProjectTools: (options) =>
            Effect.gen(function*() {
              const targets = yield* loadTargetConnectors(
                options.accountId,
                options.projectId,
                options.connectorId
              )
              const tools: Array<GatewayToolDescriptor> = []
              const authRequired: Array<GatewayAuthRequiredOutcome> = []
              const errors: Array<{ readonly connectorId: string; readonly message: string }> = []
              let allFromCache = targets.length > 0

              for (const connector of targets) {
                const res = yield* listConnectorToolsInternal(
                  connector,
                  options.publicOrigin,
                  options.bypassCache === true
                ).pipe(Effect.result)

                if (res._tag === "Failure") {
                  allFromCache = false
                  errors.push({ connectorId: connector.id, message: res.failure.message })
                  continue
                }
                if (res.success._tag === "AuthRequired") {
                  allFromCache = false
                  authRequired.push(res.success.auth)
                  continue
                }
                if (!res.success.fromCache) allFromCache = false
                for (const t of res.success.tools) {
                  if (!isToolAllowedForMemberRole(connector.roleToolAllowlist, options.callerRole, t.name).allowed) {
                    continue
                  }
                  if (!options.query || matchesToolQuery(t, options.query)) tools.push(t)
                }
              }

              return { tools, fromCache: allFromCache, authRequired, errors }
            }).pipe(
              withMcpSpan({ method: "gateway/listProjectTools", accountId: options.accountId })
            ),

          callConnectorTool: (input) =>
            Effect.gen(function*() {
              const connector = yield* loadRequiredConnector(
                input.accountId,
                input.projectId,
                input.connectorId,
                true
              )
              const roleDecision = isToolAllowedForMemberRole(
                connector.roleToolAllowlist,
                input.callerRole,
                input.toolName
              )
              if (!roleDecision.allowed) {
                return yield* Effect.fail(
                  new McpGatewayError({
                    connectorId: input.connectorId,
                    status: 403,
                    code: "tool_not_allowed_for_role",
                    message:
                      roleDecision.reason ??
                      `Tool '${input.toolName}' is not permitted for your workspace role`
                  })
                )
              }

              const resolved = yield* resolveToolDescriptor(
                connector,
                input.toolName,
                input.publicOrigin
              ).pipe(Effect.mapError((err) => mapClientErrorToGateway(connector.id, err)))

              if (resolved._tag === "AuthRequired") return resolved.auth
              const tool = resolved.tool
              const readOnly = isToolReadOnly(tool)

              if (input.requestState === undefined) {
                const inputDiags = validateInputAgainstSchema(input.arguments, tool.inputSchema)
                if (inputDiags.length > 0) {
                  return yield* Effect.fail(
                    new McpGatewayError({
                      connectorId: connector.id,
                      status: 422,
                      code: "invalid_tool_arguments",
                      message: `Tool '${input.toolName}' arguments failed inputSchema validation: ${inputDiags.join("; ")}`,
                      diagnostics: inputDiags
                    })
                  )
                }
              }

              const cleanIdempotencyKey =
                typeof input.idempotencyKey === "string" && input.idempotencyKey.trim().length > 0
                  ? input.idempotencyKey.trim()
                  : undefined
              const callExtraHeaders: Record<string, string> = {}
              if (cleanIdempotencyKey !== undefined) callExtraHeaders["Idempotency-Key"] = cleanIdempotencyKey
              if (input.accountProfile && input.accountProfile.trim().length > 0) {
                callExtraHeaders["x-openagents-plugin-account"] = input.accountProfile.trim()
              }

              const outcome = yield* executeGuarded({
                connector,
                publicOrigin: input.publicOrigin,
                capabilities: input.capabilities,
                ...(Object.keys(callExtraHeaders).length > 0 ? { extraHeaders: callExtraHeaders } : {}),
                idempotentRead: readOnly,
                run: (client) =>
                  client
                    .callTool(
                      {
                        tool,
                        ...(input.arguments !== undefined ? { arguments: input.arguments } : {}),
                        ...(input.inputResponses !== undefined
                          ? { inputResponses: input.inputResponses }
                          : {}),
                        ...(input.requestState !== undefined
                          ? { requestState: input.requestState }
                          : {})
                      },
                      input.timeoutMs !== undefined
                        ? { timeout: Duration.millis(input.timeoutMs) }
                        : undefined
                    )
                    .pipe(
                      Effect.map(
                        (result) =>
                          ({
                            status: "complete" as const,
                            connectorId: connector.id,
                            toolName: input.toolName,
                            protocolVersion: client.protocolVersion,
                            result
                          }) satisfies GatewayCallToolOutcome
                      ),
                      Effect.catch((err) => {
                        if (
                          McpClientError.isMcpClientError(err) &&
                          err.reason._tag === "InputRequiredError"
                        ) {
                          return Effect.succeed<GatewayCallToolOutcome>({
                            status: "input_required" as const,
                            connectorId: connector.id,
                            toolName: input.toolName,
                            ...(err.reason.result.inputRequests !== undefined
                              ? { inputRequests: err.reason.result.inputRequests }
                              : {}),
                            ...(err.reason.result.requestState !== undefined
                              ? { requestState: err.reason.result.requestState }
                              : {})
                          })
                        }
                        return Effect.fail(err)
                      })
                    )
              }).pipe(Effect.mapError((err) => mapClientErrorToGateway(connector.id, err)))

              if (outcome._tag === "AuthRequired") return outcome.auth

              // Scrub plaintext + URL/Base64/Base64url/Hex secret variants on all results & `isError` frames.
              const scrubList = yield* collectScrubSecretsForConnector(connector)
              const scrubbedOutcome: GatewayCallToolOutcome =
                outcome.value.status === "complete"
                  ? {
                      ...outcome.value,
                      result: scrubMcpOutputAndErrorFrame(outcome.value.result, {
                        secrets: scrubList,
                        includeBuiltinPatterns: true,
                        detectEncodedSecrets: true
                      }).value
                    }
                  : outcome.value

              if (
                scrubbedOutcome.status === "complete" &&
                tool.outputSchema !== undefined &&
                scrubbedOutcome.result.isError !== true
              ) {
                if (scrubbedOutcome.result.structuredContent === undefined) {
                  return yield* Effect.fail(
                    new McpGatewayError({
                      connectorId: connector.id,
                      status: 502,
                      code: "output_schema_violation",
                      message: `MCP tool '${tool.name}' on connector '${connector.id}' declared outputSchema but returned no structuredContent`,
                      diagnostics: ["$: missing structuredContent"]
                    })
                  )
                }
                const diagnostics = validateOutputAgainstSchema(
                  scrubbedOutcome.result.structuredContent,
                  tool.outputSchema
                )
                if (diagnostics.length > 0) {
                  return yield* Effect.fail(
                    new McpGatewayError({
                      connectorId: connector.id,
                      status: 502,
                      code: "output_schema_violation",
                      message: `MCP tool '${tool.name}' on connector '${connector.id}' returned structuredContent violating outputSchema: ${diagnostics.slice(0, 5).join("; ")}`,
                      diagnostics
                    })
                  )
                }
              }

              return scrubbedOutcome
            }).pipe(
              withMcpSpan({
                method: "gateway/callConnectorTool",
                target: `${input.connectorId}__${input.toolName}`,
                accountId: input.accountId
              })
            ),

          listProjectSkills: (options) =>
            Effect.gen(function*() {
              const targets = yield* loadTargetConnectors(
                options.accountId,
                options.projectId,
                options.connectorId
              )
              const skills: Array<GatewaySkillDescriptor> = []
              const authRequired: Array<GatewayAuthRequiredOutcome> = []
              const errors: Array<{ readonly connectorId: string; readonly message: string }> = []

              for (const connector of targets) {
                const res = yield* executeGuarded({
                  connector,
                  publicOrigin: options.publicOrigin,
                  idempotentRead: true,
                  run: (client) => client.listSkills()
                }).pipe(Effect.result)

                if (res._tag === "Failure") {
                  errors.push({ connectorId: connector.id, message: res.failure.message })
                  continue
                }
                if (res.success._tag === "AuthRequired") {
                  authRequired.push(res.success.auth)
                  continue
                }
                for (const sk of res.success.value) {
                  skills.push({
                    connectorId: connector.id,
                    connectorName: connector.name,
                    uri: sk.uri,
                    name: sk.frontmatter.name,
                    description: sk.frontmatter.description,
                    fileCount: Array.isArray(sk.resources) ? sk.resources.length : 0
                  })
                }
              }

              return { skills, authRequired, errors }
            }),

          readConnectorSkill: (options) =>
            Effect.gen(function*() {
              const connector = yield* loadRequiredConnector(options.accountId, options.projectId, options.connectorId)
              const res = yield* executeGuarded({
                connector,
                publicOrigin: options.publicOrigin,
                idempotentRead: true,
                run: (client) =>
                  Effect.gen(function*() {
                    const skill = yield* client.getSkill({ uri: options.skillUri })
                    return yield* client.readSkillResource({ skill, uri: options.fileUri ?? options.skillUri })
                  })
              }).pipe(Effect.mapError((err) => mapClientErrorToGateway(connector.id, err)))
              if (res._tag === "AuthRequired") return res.auth
              return { status: "ok" as const, contents: res.value.contents }
            }),

          readConnectorResource: (options) =>
            Effect.gen(function*() {
              const connector = yield* loadRequiredConnector(options.accountId, options.projectId, options.connectorId)
              const res = yield* executeGuarded({
                connector,
                publicOrigin: options.publicOrigin,
                idempotentRead: true,
                run: (client) => client.readResource({ uri: options.uri })
              }).pipe(Effect.mapError((err) => mapClientErrorToGateway(connector.id, err)))
              if (res._tag === "AuthRequired") return res.auth
              return { status: "ok" as const, contents: res.value.contents }
            }),

          getConnectorHealth: (accountId, projectId, connectorId) =>
            Effect.gen(function*() {
              const nowMs = yield* Clock.currentTimeMillis
              return snapshotBreakerHealth(makeCircuitKey(accountId, projectId, connectorId), connectorId, nowMs)
            }),

          listProjectConnectorHealth: (accountId, projectId) =>
            Effect.gen(function*() {
              const nowMs = yield* Clock.currentTimeMillis
              const views = yield* vault.listConnectors(accountId, projectId).pipe(Effect.orElseSucceed(() => []))
              return views.map((v) => snapshotBreakerHealth(makeCircuitKey(accountId, projectId, v.id), v.id, nowMs))
            }),

          probeConnectorHealth: (options) =>
            Effect.gen(function*() {
              const connector = yield* loadRequiredConnector(options.accountId, options.projectId, options.connectorId, true)
              yield* executeGuarded({ connector, publicOrigin: options.publicOrigin, idempotentRead: false, run: (client) => client.listTools() }).pipe(Effect.result)
              const nowMs = yield* Clock.currentTimeMillis
              return snapshotBreakerHealth(makeCircuitKey(options.accountId, options.projectId, options.connectorId), options.connectorId, nowMs)
            }),

          setPluginGrant: (grant) =>
            Effect.sync(() => {
              multiAccount.setPluginGrant(grant)
            }),

          switchConnectorAccountProfile: (options) =>
            Effect.try({
              try: () =>
                multiAccount.switchProfile({
                  scopeKey: makeCircuitKey(options.accountId, options.projectId, options.connectorId),
                  connectorId: options.connectorId,
                  profileId: options.profileId,
                  secretValue: options.secretValue,
                  headerName: options.headerName
                }),
              catch: (err) =>
                new McpGatewayError({
                  connectorId: options.connectorId,
                  status:
                    err instanceof PluginAccountBrokerError && err.code === "invalid_profile_id"
                      ? 400
                      : 404,
                  code: err instanceof PluginAccountBrokerError ? err.code : "unknown_account_profile",
                  message: err instanceof Error ? err.message : String(err)
                })
            }),

          relayPluginUpstream: (input) =>
            executePluginUpstreamRelayEffect({
              http,
              multiAccount,
              clearingHandler,
              loadRequiredConnector,
              resolveInitialAccessToken,
              buildHeadersForConnector,
              mapBuildHeadersError: (connectorId, err) =>
                err instanceof McpGatewayError ? err : mapVaultToGateway(connectorId)(err),
              collectScrubSecretsForConnector,
              makeGatewayError: (opts) => new McpGatewayError(opts),
              input
            })
        })
      })
    )

  static readonly layer = McpGateway.layerWithConfig()
}
