import { Context, Effect, Layer, Option, Redacted } from "effect"
import type { AgentRuntimeKind, AgentRuntimeRecord } from "@openagentsinc/shared/agent-runtimes.ts"
import {
  makeConversationId,
  makeTurnId,
  type CloudSyncEventInput
} from "@openagentsinc/shared/cloud-wire.ts"
import type { CanonicalCloudUsage } from "@openagentsinc/shared/provider-adapter-core.ts"
import { sanitizeProviderShortText } from "@openagentsinc/shared/provider-security.ts"
import { AgentRuntimeStore, type AgentRuntimeStoreApi } from "../AgentRuntimeStore.ts"
import { DesktopHostHub, type DesktopHostHubApi } from "../DesktopHostHub.ts"
import {
  GitHubWebhookStateStore,
  type GitHubWebhookStateStoreApi
} from "../GitHubWebhookService.ts"
import { MobilePushService, type MobilePushServiceApi } from "../MobilePushService.ts"
import {
  ProviderAccountService,
  type ProviderAccountServiceApi
} from "../ProviderAccountService.ts"
import {
  SecretProviderRegistry,
  type SecretProviderRegistryApi
} from "../secrets/SecretProvider.ts"
import {
  loadAllConversationEvents,
  SessionEventStore,
  type SessionEventStoreApi
} from "../SessionEventStore.ts"
import {
  makeA2aAgentClient,
  type A2aAgentCard,
  type A2aArtifactSummary
} from "./A2aAgentAdapter.ts"
import {
  RemoteRuntimeError,
  sanitizeCloudEventInputForStorage,
  validateRemoteRuntimeUrl,
  type ExtractedPullRequestLink,
  type RemoteCredentialResolver,
  type RemoteEventSink,
  type RemotePushNotificationInput,
  type ResolvedRemoteCredentials
} from "./common.ts"
import {
  emitDevinSessionSnapshot,
  makeDevinCloudClient,
  parseDevinWebhookPayload,
  processSignedDevinWebhook,
  verifyDevinWebhookSignature,
  type ProcessDevinWebhookResult
} from "./DevinCloudAdapter.ts"
import {
  makeExternalConversationId,
  syncExternalSessions,
  type AcpExternalSessionProvider,
  type ExternalSessionSyncResult
} from "./ExternalSessionSync.ts"
import {
  streamOpenAiCompatAgentTurn,
  type OpenAiCompatMessage,
  type OpenAiCompatToolCallSummary
} from "./OpenAiCompatAgentAdapter.ts"
import {
  makeOpenClawGatewayClient,
  type OpenClawAgentInfo,
  type OpenClawApprovalAck,
  type OpenClawGatewayClientApi,
  type OpenClawPendingApproval,
  type OpenClawSessionInfo,
  type OpenClawWebSocketFactory
} from "./OpenClawGatewayAdapter.ts"

/**
 * Control-Plane Remote External Agent Loop Adapter Service (#46 / ACP-5).
 *
 * Runs directly on the OpenAgents control plane with ZERO Cloud Run sandbox
 * required to converse with hosted SaaS agents or remote daemon gateways:
 * - `remote_api`: Cognition Devin API v3 + Signed Webhooks
 * - `remote_ws`: OpenClaw WebSocket Gateway RPC (wss:// / Tailscale / Desktop Host tunnel)
 * - `openai_compat`: Hermes remote multi-profile / OpenAI-compatible HTTP SSE agents
 * - `a2a`: Google/LF Agent-to-Agent (A2A) JSON-RPC + Agent Card discovery
 *
 * Enforces `validateProviderBaseUrl` SSRF protection across every remote target,
 * resolves credentials strictly server-side (via `SecretProviderRegistry`,
 * `ProviderAccountService`, or injectable resolver) without ever writing secrets
 * to `SessionEventStore`, logs, or API responses, and bridges canonical
 * `openagents.chat.event.v2` events directly into `SessionEventStore` +
 * `MobilePushService`.
 */

export interface ExternalSessionBinding {
  readonly accountId: string
  readonly runtimeId: string
  readonly runtimeKind: AgentRuntimeKind
  readonly externalSessionId: string
  readonly conversationId: string
  readonly turnId?: string | undefined
  readonly title?: string | undefined
  readonly updatedAtMs: number
}

export interface RemoteStartTurnInput {
  readonly accountId: string
  readonly runtimeId: string
  readonly runtime?: AgentRuntimeRecord | undefined
  readonly conversationId?: string | undefined
  readonly turnId?: string | undefined
  readonly prompt: string
  readonly title?: string | undefined
  readonly model?: string | undefined
  readonly profile?: string | undefined
  readonly externalSessionId?: string | undefined
  readonly agentId?: string | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly snapshotId?: string | undefined
  readonly playbookId?: string | undefined
  readonly messages?: ReadonlyArray<OpenAiCompatMessage> | undefined
  readonly extraHeaders?: Readonly<Record<string, string>> | undefined
  readonly secretRef?: string | undefined
  readonly discoverAgentCard?: boolean | undefined
  readonly skipUserMessage?: boolean | undefined
  readonly signal?: AbortSignal | undefined
}

export interface RemoteTurnResult {
  readonly conversationId: string
  readonly turnId: string
  readonly runtimeId: string
  readonly runtimeKind: AgentRuntimeKind
  readonly status: "working" | "blocked" | "completed" | "failed" | "cancelled"
  readonly text: string
  readonly reasoning?: string | undefined
  readonly externalSessionId?: string | undefined
  readonly externalTaskId?: string | undefined
  readonly externalUrl?: string | undefined
  readonly pullRequests: ReadonlyArray<ExtractedPullRequestLink>
  readonly pendingApprovals: ReadonlyArray<OpenClawPendingApproval>
  readonly toolCalls?: ReadonlyArray<OpenAiCompatToolCallSummary> | undefined
  readonly artifacts?: ReadonlyArray<A2aArtifactSummary> | undefined
  readonly usage?: CanonicalCloudUsage | null | undefined
  readonly eventsEmitted: number
}

export interface RemoteSteerTurnInput {
  readonly accountId: string
  readonly runtimeId: string
  readonly runtime?: AgentRuntimeRecord | undefined
  readonly conversationId: string
  readonly externalSessionId?: string | undefined
  readonly message: string
  readonly secretRef?: string | undefined
}

export interface RemoteCancelTurnInput {
  readonly accountId: string
  readonly runtimeId: string
  readonly runtime?: AgentRuntimeRecord | undefined
  readonly conversationId: string
  readonly turnId?: string | undefined
  readonly externalSessionId?: string | undefined
  readonly externalTaskId?: string | undefined
  readonly secretRef?: string | undefined
}

export interface RemoteRespondApprovalInput {
  readonly accountId: string
  readonly runtimeId: string
  readonly runtime?: AgentRuntimeRecord | undefined
  readonly conversationId: string
  readonly turnId?: string | undefined
  readonly ticket?: number | undefined
  readonly approvalId?: string | undefined
  readonly approved: boolean
  readonly option?: string | undefined
  readonly reason?: string | undefined
  readonly answerText?: string | undefined
  readonly externalSessionId?: string | undefined
  readonly externalTaskId?: string | undefined
  readonly secretRef?: string | undefined
}

export interface RemoteRespondApprovalResult {
  readonly ok: boolean
  readonly runtimeId: string
  readonly runtimeKind: AgentRuntimeKind
  readonly conversationId: string
  readonly approved: boolean
  readonly decision: string
  readonly approvalId?: string | undefined
  readonly ticket?: number | undefined
}

export interface DiscoverA2aAgentCardInput {
  readonly accountId: string
  readonly runtimeId?: string | undefined
  readonly runtime?: AgentRuntimeRecord | undefined
  readonly baseUrl?: string | undefined
  readonly secretRef?: string | undefined
}

export interface HandleDevinWebhookInput {
  readonly rawBody: string
  readonly signatureHeader: string | null | undefined
  readonly deliveryIdHeader?: string | null | undefined
  readonly runtimeId?: string | undefined
  readonly accountId?: string | undefined
  readonly conversationId?: string | undefined
  readonly turnId?: string | undefined
}

export interface SyncRuntimeSessionsInput {
  readonly accountId: string
  readonly runtimeId: string
  readonly runtime?: AgentRuntimeRecord | undefined
  readonly limit?: number | undefined
  readonly secretRef?: string | undefined
  readonly acpSessionProvider?: AcpExternalSessionProvider | undefined
}

export interface RemoteRuntimeAdapterApi {
  readonly startTurn: (
    input: RemoteStartTurnInput
  ) => Effect.Effect<RemoteTurnResult, RemoteRuntimeError>
  readonly steerTurn: (
    input: RemoteSteerTurnInput
  ) => Effect.Effect<{ readonly ok: boolean; readonly externalSessionId: string }, RemoteRuntimeError>
  readonly cancelTurn: (
    input: RemoteCancelTurnInput
  ) => Effect.Effect<{ readonly cancelled: boolean }, RemoteRuntimeError>
  readonly respondApproval: (
    input: RemoteRespondApprovalInput
  ) => Effect.Effect<RemoteRespondApprovalResult, RemoteRuntimeError>
  readonly discoverAgentCard: (
    input: DiscoverA2aAgentCardInput
  ) => Effect.Effect<A2aAgentCard, RemoteRuntimeError>
  readonly listOpenClawAgentsAndSessions: (input: {
    readonly accountId: string
    readonly runtimeId: string
    readonly runtime?: AgentRuntimeRecord | undefined
    readonly secretRef?: string | undefined
  }) => Effect.Effect<
    {
      readonly agents: ReadonlyArray<OpenClawAgentInfo>
      readonly sessions: ReadonlyArray<OpenClawSessionInfo>
    },
    RemoteRuntimeError
  >
  readonly handleDevinWebhook: (
    input: HandleDevinWebhookInput
  ) => Effect.Effect<ProcessDevinWebhookResult & { readonly conversationId: string }, RemoteRuntimeError>
  readonly syncExternalSessions: (
    input: SyncRuntimeSessionsInput
  ) => Effect.Effect<ExternalSessionSyncResult, RemoteRuntimeError>
  readonly registerExternalSessionBinding: (
    binding: Omit<ExternalSessionBinding, "updatedAtMs">
  ) => Effect.Effect<ExternalSessionBinding>
  readonly getExternalSessionBinding: (
    externalSessionId: string
  ) => Effect.Effect<ExternalSessionBinding | null>
  readonly listPendingApprovals: (
    accountId: string,
    conversationId?: string | undefined
  ) => Effect.Effect<ReadonlyArray<OpenClawPendingApproval>>
  readonly closeAllConnections: () => Effect.Effect<void>
}

export interface RemoteRuntimeAdapterDeps {
  readonly runtimeStore: AgentRuntimeStoreApi
  readonly eventStore: SessionEventStoreApi
  readonly mobilePush: MobilePushServiceApi
  readonly webhookStateStore: GitHubWebhookStateStoreApi
  readonly secretRegistry?: SecretProviderRegistryApi | undefined
  readonly providerAccounts?: ProviderAccountServiceApi | undefined
  readonly desktopHostHub?: DesktopHostHubApi | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly webSocketFactory?: OpenClawWebSocketFactory | undefined
  readonly credentialResolver?: RemoteCredentialResolver | undefined
  readonly acpSessionProvider?: AcpExternalSessionProvider | undefined
  readonly devinWebhookSecretResolver?:
    | ((input: {
        readonly runtimeId?: string | undefined
        readonly sessionId?: string | undefined
      }) => Effect.Effect<string | null>)
    | undefined
  /**
   * Explicit opt-in ONLY for deterministic local unit/integration tests.
   * NEVER enabled in production layers.
   */
  readonly allowLoopbackForTest?: boolean | undefined
}

interface TrackedOpenClawApproval {
  readonly accountId: string
  readonly runtimeId: string
  readonly conversationId: string
  readonly turnId: string
  readonly approval: OpenClawPendingApproval
  readonly client: OpenClawGatewayClientApi
}

export const makeRemoteRuntimeAdapter = (
  deps: RemoteRuntimeAdapterDeps
): RemoteRuntimeAdapterApi => {
  const bindingsByExtId = new Map<string, ExternalSessionBinding>()
  const bindingsByConvKey = new Map<string, ExternalSessionBinding>()
  const activeAbortControllers = new Map<string, AbortController>()
  const openClawClients = new Map<string, OpenClawGatewayClientApi>()
  const pendingOpenClawApprovals = new Map<string, TrackedOpenClawApproval>()

  const convBindKey = (accountId: string, conversationId: string) => `${accountId}\0${conversationId}`
  const clientPoolKey = (accountId: string, runtimeId: string) => `${accountId}\0${runtimeId}`

  const saveBinding = (binding: Omit<ExternalSessionBinding, "updatedAtMs">): ExternalSessionBinding => {
    const full: ExternalSessionBinding = { ...binding, updatedAtMs: Date.now() }
    bindingsByExtId.set(full.externalSessionId, full)
    bindingsByConvKey.set(convBindKey(full.accountId, full.conversationId), full)
    return full
  }

  const resolveRuntime = (
    accountId: string,
    runtimeId: string,
    explicit?: AgentRuntimeRecord
  ): Effect.Effect<AgentRuntimeRecord, RemoteRuntimeError> => {
    if (explicit) return Effect.succeed(explicit)
    return deps.runtimeStore.getRuntime(accountId, runtimeId).pipe(
      Effect.mapError(
        (err) =>
          new RemoteRuntimeError(
            err.message,
            err.status,
            err.code === "not_found" ? "not_found" : "upstream_error"
          )
      ),
      Effect.flatMap((rt) =>
        rt
          ? Effect.succeed(rt)
          : Effect.fail(
              new RemoteRuntimeError(`Agent runtime "${runtimeId}" not found.`, 404, "not_found")
            )
      )
    )
  }

  const resolveSecretRefValue = (
    secretRef: string,
    sessionId?: string
  ): Effect.Effect<Redacted.Redacted<string> | undefined, RemoteRuntimeError> =>
    Effect.gen(function*() {
      if (!deps.secretRegistry) return undefined
      const trimmed = secretRef.trim()
      if (trimmed.length === 0) return undefined
      if (trimmed.startsWith("oa-sec-ref:") && sessionId) {
        return yield* deps.secretRegistry
          .consumeSecretRef({ ref: trimmed, sessionId })
          .pipe(
            Effect.mapError(
              (err) => new RemoteRuntimeError(err.message, err.status, "auth_required")
            )
          )
      }
      for (const source of deps.secretRegistry.listSources()) {
        const driver = deps.secretRegistry.getDriver(source.id)
        if (driver && driver.isReference(trimmed)) {
          return yield* deps.secretRegistry
            .resolveReference(source.id, trimmed)
            .pipe(
              Effect.mapError(
                (err) => new RemoteRuntimeError(err.message, err.status, "auth_required")
              )
            )
        }
      }
      return undefined
    })

  /**
   * Resolves credentials strictly server-side from:
   * 1. Injectable `credentialResolver`
   * 2. `SecretProviderRegistry` (`oa-sec-ref:` one-time ref or `op://` reference)
   * 3. `ProviderAccountService` (when `runtime.providerAccountId` is linked)
   * 4. Server environment fallbacks (`OA_DEVIN_API_KEY`, `OA_OPENCLAW_GATEWAY_TOKEN`, etc.)
   *
   * Returned values stay wrapped in `Redacted<string>` and NEVER touch
   * `SessionEventStore`, logs, or API responses.
   */
  const resolveCredentials = (input: {
    readonly accountId: string
    readonly runtime: AgentRuntimeRecord
    readonly sessionId?: string | undefined
    readonly secretRef?: string | undefined
  }): Effect.Effect<ResolvedRemoteCredentials, RemoteRuntimeError> =>
    Effect.gen(function*() {
      let resolved: ResolvedRemoteCredentials = {}

      if (deps.credentialResolver) {
        resolved = yield* deps.credentialResolver({
          accountId: input.accountId,
          runtime: input.runtime,
          sessionId: input.sessionId
        })
      }

      if (!resolved.bearerToken && !resolved.apiKey && input.secretRef) {
        const fromRef = yield* resolveSecretRefValue(input.secretRef, input.sessionId)
        if (fromRef) {
          resolved = { ...resolved, bearerToken: fromRef }
        }
      }

      if (
        !resolved.bearerToken &&
        !resolved.apiKey &&
        (input.runtime.transportConfig.kind === "acp_http" ||
          input.runtime.transportConfig.kind === "acp_ws") &&
        input.runtime.transportConfig.authSecretRef
      ) {
        const fromTransportRef = yield* resolveSecretRefValue(
          input.runtime.transportConfig.authSecretRef,
          input.sessionId
        )
        if (fromTransportRef) {
          resolved = { ...resolved, bearerToken: fromTransportRef }
        }
      }

      if (!resolved.bearerToken && !resolved.apiKey && input.runtime.providerAccountId && deps.providerAccounts) {
        const execCreds = yield* deps.providerAccounts
          .resolveCredentialsForExecution(input.accountId, input.runtime.providerAccountId, {
            target: "cloud"
          })
          .pipe(Effect.catch(() => Effect.succeed(null)))
        if (execCreds) {
          if (execCreds.kind === "api_key") {
            resolved = { ...resolved, apiKey: execCreds.apiKey }
          } else if (execCreds.kind === "oauth_subscription" || execCreds.kind === "setup_token") {
            resolved = { ...resolved, bearerToken: execCreds.accessToken }
          }
        }
      }

      // Server-side env fallbacks (never exposed to clients)
      if (!resolved.bearerToken && !resolved.apiKey) {
        if (input.runtime.kind === "remote_api") {
          const envKey = (process.env["OA_DEVIN_API_KEY"] ?? "").trim()
          if (envKey.length > 0) resolved = { ...resolved, apiKey: Redacted.make(envKey) }
        } else if (input.runtime.kind === "remote_ws") {
          const envTok = (process.env["OA_OPENCLAW_GATEWAY_TOKEN"] ?? "").trim()
          const envDev = (process.env["OA_OPENCLAW_DEVICE_KEY"] ?? "").trim()
          resolved = {
            ...resolved,
            ...(envTok.length > 0 ? { bearerToken: Redacted.make(envTok) } : {}),
            ...(envDev.length > 0 && !resolved.deviceKey
              ? { deviceKey: Redacted.make(envDev) }
              : {})
          }
        } else if (input.runtime.kind === "openai_compat") {
          const envKey = (process.env["OA_HERMES_API_KEY"] ?? "").trim()
          if (envKey.length > 0) resolved = { ...resolved, apiKey: Redacted.make(envKey) }
        } else if (input.runtime.kind === "a2a") {
          const envTok = (process.env["OA_A2A_AUTH_TOKEN"] ?? "").trim()
          if (envTok.length > 0) resolved = { ...resolved, bearerToken: Redacted.make(envTok) }
        }
      }

      return resolved
    })

  const makeEventSink = (ctx: {
    readonly accountId: string
    readonly conversationId: string
    readonly turnId: string
    readonly defaultModel?: string | undefined
    readonly defaultSourceDevice: string
    readonly threadTitle: string
  }): RemoteEventSink => ({
    emitEvent: (ev: CloudSyncEventInput, meta) =>
      deps.eventStore
        .appendEvent(ctx.accountId, {
          conversation: ctx.conversationId,
          turn: ctx.turnId,
          event: sanitizeCloudEventInputForStorage(ev),
          compute: "cloud",
          model: meta?.model ?? ctx.defaultModel ?? "",
          sourceDevice: meta?.sourceDevice ?? ctx.defaultSourceDevice
        })
        .pipe(
          Effect.asVoid,
          Effect.mapError(
            (err) =>
              new RemoteRuntimeError(
                `Failed to append remote canonical event: ${err.message}`,
                500,
                "upstream_error"
              )
          )
        ),
    notifyPush: (notif: RemotePushNotificationInput) =>
      deps.mobilePush
        .notifyStateTransition({
          accountId: ctx.accountId,
          conversationId: ctx.conversationId,
          turnId: ctx.turnId,
          ...(notif.ticket !== undefined ? { ticket: notif.ticket } : {}),
          threadTitle: notif.threadTitle ?? ctx.threadTitle,
          triggerKind: notif.triggerKind,
          ...(notif.detail !== undefined ? { detail: notif.detail } : {}),
          ...(notif.discriminator !== undefined ? { discriminator: notif.discriminator } : {}),
          coalesceWindowMs: 3_000
        })
        .pipe(Effect.asVoid, Effect.catch(() => Effect.void))
  })

  const checkDesktopBridgeTunnelAllowed = (
    accountId: string,
    runtime: AgentRuntimeRecord
  ): Effect.Effect<boolean> =>
    Effect.gen(function*() {
      if (runtime.hostScope !== "desktop") return false
      if (!runtime.desktopHostId) return true
      if (!deps.desktopHostHub) return true
      const listed = yield* deps.desktopHostHub
        .listHosts(accountId)
        .pipe(Effect.catch(() => Effect.succeed({ hosts: [], audit: [] })))
      return listed.hosts.some((h) => h.id === runtime.desktopHostId)
    })

  const getOrCreateOpenClawClient = (
    accountId: string,
    runtime: AgentRuntimeRecord,
    credentials: ResolvedRemoteCredentials,
    allowDesktopTunnel: boolean
  ): Effect.Effect<OpenClawGatewayClientApi, RemoteRuntimeError> =>
    Effect.gen(function*() {
      if (runtime.transportConfig.kind !== "remote_ws") {
        return yield* Effect.fail(
          new RemoteRuntimeError(
            `Runtime "${runtime.runtimeId}" does not use remote_ws transport.`,
            400,
            "unsupported_runtime"
          )
        )
      }
      const key = clientPoolKey(accountId, runtime.runtimeId)
      const existing = openClawClients.get(key)
      if (existing) return existing
      const client = makeOpenClawGatewayClient({
        baseUrl: runtime.transportConfig.baseUrl,
        credentials,
        extraHeaders: runtime.transportConfig.extraHeaders,
        webSocketFactory: deps.webSocketFactory,
        allowLoopbackForTest: deps.allowLoopbackForTest,
        allowDesktopBridgeLoopbackTunnel: allowDesktopTunnel
      })
      openClawClients.set(key, client)
      return client
    })

  const buildConversationMessagesForOpenAiCompat = (
    accountId: string,
    conversationId: string,
    currentPrompt: string
  ): Effect.Effect<ReadonlyArray<OpenAiCompatMessage>, RemoteRuntimeError> =>
    Effect.gen(function*() {
      const prior = yield* loadAllConversationEvents(deps.eventStore, accountId, conversationId).pipe(
        Effect.catch(() => Effect.succeed([]))
      )
      const messages: Array<OpenAiCompatMessage> = []
      let assistantBuf = ""
      const flushAssistant = () => {
        if (assistantBuf.trim().length > 0) {
          messages.push({ role: "assistant", content: assistantBuf })
          assistantBuf = ""
        }
      }
      for (const ev of prior) {
        if (ev.kind === "user_message" && ev.text.trim().length > 0) {
          flushAssistant()
          messages.push({ role: "user", content: ev.text })
        } else if (ev.kind === "text_delta" && ev.text.length > 0) {
          assistantBuf += ev.text
        } else if (ev.kind === "completed") {
          if (assistantBuf.length === 0 && ev.text.trim().length > 0) {
            assistantBuf = ev.text
          }
          flushAssistant()
        }
      }
      flushAssistant()
      const last = messages[messages.length - 1]
      if (!last || last.role !== "user" || last.content !== currentPrompt) {
        messages.push({ role: "user", content: currentPrompt })
      }
      return messages
    })

  const startTurn: RemoteRuntimeAdapterApi["startTurn"] = (input) =>
    Effect.gen(function*() {
      const prompt = input.prompt.trim()
      if (prompt.length === 0) {
        return yield* Effect.fail(
          new RemoteRuntimeError("Remote turn prompt cannot be empty.", 400, "invalid_input")
        )
      }

      const runtime = yield* resolveRuntime(input.accountId, input.runtimeId, input.runtime)
      const conversationId = input.conversationId?.trim() || makeConversationId()
      const turnId = input.turnId?.trim() || makeTurnId()
      const threadTitle =
        sanitizeProviderShortText(input.title ?? prompt, 120) || runtime.displayName

      yield* deps.eventStore
        .ensureConversation(input.accountId, conversationId, {
          title: threadTitle,
          sourceDevice: `remote:${runtime.kind}`
        })
        .pipe(
          Effect.mapError(
            (err) =>
              new RemoteRuntimeError(
                `Failed to initialize conversation: ${err.message}`,
                500,
                "upstream_error"
              )
          )
        )

      const credentials = yield* resolveCredentials({
        accountId: input.accountId,
        runtime,
        sessionId: conversationId,
        secretRef: input.secretRef
      })

      const sink = makeEventSink({
        accountId: input.accountId,
        conversationId,
        turnId,
        defaultModel:
          input.model ??
          ("model" in runtime.transportConfig ? runtime.transportConfig.model : undefined),
        defaultSourceDevice: `remote:${runtime.kind}`,
        threadTitle
      })

      const emitInitialUserMessage = () =>
        input.skipUserMessage === true
          ? Effect.void
          : sink.emitEvent({ kind: "user_message", text: prompt }, { sourceDevice: "web" })

      // ---- 1. Devin API v3 (`remote_api`) ----
      if (runtime.kind === "remote_api" && runtime.transportConfig.kind === "remote_api") {
        // Validate URL upfront before emitting user_message so SSRF fails cleanly with zero writes!
        yield* validateRemoteRuntimeUrl(runtime.transportConfig.baseUrl, {
          protocolKind: "http",
          allowLoopbackForTest: deps.allowLoopbackForTest
        })

        yield* emitInitialUserMessage()

        const devin = makeDevinCloudClient({
          baseUrl: runtime.transportConfig.baseUrl,
          credentials,
          extraHeaders: {
            ...(runtime.transportConfig.extraHeaders ?? {}),
            ...(input.extraHeaders ?? {})
          },
          fetchImpl: deps.fetchImpl,
          allowLoopbackForTest: deps.allowLoopbackForTest
        })

        const existingBinding = bindingsByConvKey.get(convBindKey(input.accountId, conversationId))
        const targetExternalId = input.externalSessionId?.trim() || existingBinding?.externalSessionId

        if (targetExternalId) {
          const sent = yield* devin.sendMessage(targetExternalId, prompt)
          const session =
            sent.session ?? (yield* devin.getSession(targetExternalId).pipe(Effect.catch(() => Effect.succeed(null))))
          saveBinding({
            accountId: input.accountId,
            runtimeId: runtime.runtimeId,
            runtimeKind: runtime.kind,
            externalSessionId: targetExternalId,
            conversationId,
            turnId,
            title: session?.title ?? threadTitle
          })
          const eventsEmitted = session
            ? yield* emitDevinSessionSnapshot(session, sink)
            : 0
          const status =
            session?.status === "blocked"
              ? "blocked"
              : session?.status === "finished"
                ? "completed"
                : session?.status === "failed"
                  ? "failed"
                  : session?.status === "stopped"
                    ? "cancelled"
                    : "working"
          return {
            conversationId,
            turnId,
            runtimeId: runtime.runtimeId,
            runtimeKind: runtime.kind,
            status,
            text:
              session?.messages.filter((m) => m.role === "assistant").map((m) => m.text).join("\n") ??
              "",
            externalSessionId: targetExternalId,
            ...(session?.url !== undefined ? { externalUrl: session.url } : {}),
            pullRequests: session?.pullRequests ?? [],
            pendingApprovals: [],
            eventsEmitted
          }
        }

        const created = yield* devin.createSession({
          prompt,
          title: input.title ?? threadTitle,
          tags: input.tags,
          snapshotId: input.snapshotId,
          playbookId: input.playbookId
        })
        if (created.sessionId.length > 0) {
          saveBinding({
            accountId: input.accountId,
            runtimeId: runtime.runtimeId,
            runtimeKind: runtime.kind,
            externalSessionId: created.sessionId,
            conversationId,
            turnId,
            title: created.title
          })
        }
        const eventsEmitted = yield* emitDevinSessionSnapshot(created, sink)
        const status =
          created.status === "blocked"
            ? "blocked"
            : created.status === "finished"
              ? "completed"
              : created.status === "failed"
                ? "failed"
                : created.status === "stopped"
                  ? "cancelled"
                  : "working"

        return {
          conversationId,
          turnId,
          runtimeId: runtime.runtimeId,
          runtimeKind: runtime.kind,
          status,
          text: created.messages
            .filter((m) => m.role === "assistant")
            .map((m) => m.text)
            .join("\n"),
          ...(created.sessionId ? { externalSessionId: created.sessionId } : {}),
          ...(created.url !== undefined ? { externalUrl: created.url } : {}),
          pullRequests: created.pullRequests,
          pendingApprovals: [],
          eventsEmitted
        }
      }

      // ---- 2. OpenClaw WS Gateway (`remote_ws`) ----
      if (runtime.kind === "remote_ws" && runtime.transportConfig.kind === "remote_ws") {
        const allowDesktopTunnel = yield* checkDesktopBridgeTunnelAllowed(input.accountId, runtime)
        yield* validateRemoteRuntimeUrl(runtime.transportConfig.baseUrl, {
          protocolKind: "ws",
          allowLoopbackForTest: deps.allowLoopbackForTest,
          allowDesktopBridgeLoopbackTunnel: allowDesktopTunnel
        })

        yield* emitInitialUserMessage()

        const client = yield* getOrCreateOpenClawClient(
          input.accountId,
          runtime,
          credentials,
          allowDesktopTunnel
        )
        const existingBinding = bindingsByConvKey.get(convBindKey(input.accountId, conversationId))
        const sessionKey =
          input.externalSessionId?.trim() || existingBinding?.externalSessionId || conversationId

        saveBinding({
          accountId: input.accountId,
          runtimeId: runtime.runtimeId,
          runtimeKind: runtime.kind,
          externalSessionId: sessionKey,
          conversationId,
          turnId,
          title: threadTitle
        })

        const abortController = new AbortController()
        activeAbortControllers.set(turnId, abortController)
        const onParentAbort = () => abortController.abort()
        if (input.signal) {
          if (input.signal.aborted) abortController.abort()
          else input.signal.addEventListener("abort", onParentAbort, { once: true })
        }

        const result = yield* Effect.ensuring(
          client.sendTurn({
            sessionKey,
            message: prompt,
            agentId: input.agentId ?? runtime.transportConfig.profile,
            turnId,
            threadTitle,
            sink,
            signal: abortController.signal,
            onApprovalRequested: (approval) => {
              const tracked: TrackedOpenClawApproval = {
                accountId: input.accountId,
                runtimeId: runtime.runtimeId,
                conversationId,
                turnId,
                approval,
                client
              }
              pendingOpenClawApprovals.set(approval.approvalId, tracked)
              pendingOpenClawApprovals.set(`ticket:${conversationId}:${approval.ticket}`, tracked)
            }
          }),
          Effect.sync(() => {
            activeAbortControllers.delete(turnId)
            if (input.signal) {
              input.signal.removeEventListener("abort", onParentAbort)
            }
          })
        )

        return {
          conversationId,
          turnId,
          runtimeId: runtime.runtimeId,
          runtimeKind: runtime.kind,
          status: result.status,
          text: result.text,
          externalSessionId: result.sessionKey,
          pullRequests: result.pullRequests,
          pendingApprovals: result.pendingApprovals,
          eventsEmitted: result.eventsEmitted
        }
      }

      // ---- 3. Hermes / OpenAI-Compatible HTTP SSE (`openai_compat`) ----
      if (runtime.kind === "openai_compat" && runtime.transportConfig.kind === "openai_compat") {
        yield* validateRemoteRuntimeUrl(runtime.transportConfig.baseUrl, {
          protocolKind: "http",
          allowLoopbackForTest: deps.allowLoopbackForTest
        })

        yield* emitInitialUserMessage()

        const messages =
          input.messages && input.messages.length > 0
            ? input.messages
            : yield* buildConversationMessagesForOpenAiCompat(
                input.accountId,
                conversationId,
                prompt
              )

        const abortController = new AbortController()
        activeAbortControllers.set(turnId, abortController)
        const onParentAbort = () => abortController.abort()
        if (input.signal) {
          if (input.signal.aborted) abortController.abort()
          else input.signal.addEventListener("abort", onParentAbort, { once: true })
        }

        const res = yield* Effect.ensuring(
          streamOpenAiCompatAgentTurn({
            baseUrl: runtime.transportConfig.baseUrl,
            model: input.model ?? runtime.transportConfig.model,
            profile: input.profile ?? runtime.transportConfig.profile,
            sessionId: input.externalSessionId ?? conversationId,
            messages,
            credentials,
            extraHeaders: {
              ...(runtime.transportConfig.extraHeaders ?? {}),
              ...(input.extraHeaders ?? {})
            },
            fetchImpl: deps.fetchImpl,
            signal: abortController.signal,
            allowLoopbackForTest: deps.allowLoopbackForTest,
            threadTitle,
            sink
          }),
          Effect.sync(() => {
            activeAbortControllers.delete(turnId)
            if (input.signal) {
              input.signal.removeEventListener("abort", onParentAbort)
            }
          })
        )

        return {
          conversationId,
          turnId,
          runtimeId: runtime.runtimeId,
          runtimeKind: runtime.kind,
          status: res.status,
          text: res.text,
          ...(res.reasoning.length > 0 ? { reasoning: res.reasoning } : {}),
          externalSessionId: input.externalSessionId ?? conversationId,
          pullRequests: res.pullRequests,
          pendingApprovals: [],
          toolCalls: res.toolCalls,
          usage: res.usage,
          eventsEmitted: res.eventsEmitted
        }
      }

      // ---- 4. A2A (Agent-to-Agent JSON-RPC + Agent Card) (`a2a`) ----
      if (runtime.kind === "a2a" && runtime.transportConfig.kind === "a2a") {
        yield* validateRemoteRuntimeUrl(runtime.transportConfig.baseUrl, {
          protocolKind: "http",
          allowLoopbackForTest: deps.allowLoopbackForTest
        })

        yield* emitInitialUserMessage()

        const a2a = makeA2aAgentClient({
          baseUrl: runtime.transportConfig.baseUrl,
          credentials,
          extraHeaders: {
            ...(runtime.transportConfig.extraHeaders ?? {}),
            ...(input.extraHeaders ?? {})
          },
          fetchImpl: deps.fetchImpl,
          allowLoopbackForTest: deps.allowLoopbackForTest
        })

        const agentCard =
          input.discoverAgentCard === false
            ? undefined
            : yield* a2a.discoverAgentCard().pipe(Effect.catch(() => Effect.succeed(undefined)))

        const abortController = new AbortController()
        activeAbortControllers.set(turnId, abortController)
        const onParentAbort = () => abortController.abort()
        if (input.signal) {
          if (input.signal.aborted) abortController.abort()
          else input.signal.addEventListener("abort", onParentAbort, { once: true })
        }

        const existingBinding = bindingsByConvKey.get(convBindKey(input.accountId, conversationId))
        const taskId = input.externalSessionId?.trim() || existingBinding?.externalSessionId || undefined

        const res = yield* Effect.ensuring(
          a2a.sendTaskSubscribe({
            taskId,
            sessionId: conversationId,
            message: prompt,
            threadTitle,
            agentCard,
            signal: abortController.signal,
            sink
          }),
          Effect.sync(() => {
            activeAbortControllers.delete(turnId)
            if (input.signal) {
              input.signal.removeEventListener("abort", onParentAbort)
            }
          })
        )

        saveBinding({
          accountId: input.accountId,
          runtimeId: runtime.runtimeId,
          runtimeKind: runtime.kind,
          externalSessionId: res.taskId,
          conversationId,
          turnId,
          title: threadTitle
        })

        const status =
          res.state === "input-required"
            ? "blocked"
            : res.state === "failed"
              ? "failed"
              : res.state === "canceled"
                ? "cancelled"
                : res.state === "working" || res.state === "submitted"
                  ? "working"
                  : "completed"

        return {
          conversationId,
          turnId,
          runtimeId: runtime.runtimeId,
          runtimeKind: runtime.kind,
          status,
          text: res.text,
          externalSessionId: res.taskId,
          externalTaskId: res.taskId,
          pullRequests: res.pullRequests,
          pendingApprovals: [],
          artifacts: res.artifacts,
          eventsEmitted: res.eventsEmitted
        }
      }

      return yield* Effect.fail(
        new RemoteRuntimeError(
          `Runtime "${runtime.runtimeId}" (kind="${runtime.kind}") is not a remote adapter runtime.`,
          400,
          "unsupported_runtime"
        )
      )
    })

  const steerTurn: RemoteRuntimeAdapterApi["steerTurn"] = (input) =>
    Effect.gen(function*() {
      const runtime = yield* resolveRuntime(input.accountId, input.runtimeId, input.runtime)
      const credentials = yield* resolveCredentials({
        accountId: input.accountId,
        runtime,
        sessionId: input.conversationId,
        secretRef: input.secretRef
      })
      const binding = bindingsByConvKey.get(convBindKey(input.accountId, input.conversationId))
      const externalSessionId = input.externalSessionId?.trim() || binding?.externalSessionId

      if (runtime.kind === "remote_api" && runtime.transportConfig.kind === "remote_api") {
        if (!externalSessionId) {
          return yield* Effect.fail(
            new RemoteRuntimeError("No active Devin session bound to this conversation.", 404, "not_found")
          )
        }
        const devin = makeDevinCloudClient({
          baseUrl: runtime.transportConfig.baseUrl,
          credentials,
          extraHeaders: runtime.transportConfig.extraHeaders,
          fetchImpl: deps.fetchImpl,
          allowLoopbackForTest: deps.allowLoopbackForTest
        })
        yield* devin.sendMessage(externalSessionId, input.message)
        return { ok: true, externalSessionId }
      }

      if (runtime.kind === "remote_ws" && runtime.transportConfig.kind === "remote_ws") {
        const allowDesktopTunnel = yield* checkDesktopBridgeTunnelAllowed(input.accountId, runtime)
        const client = yield* getOrCreateOpenClawClient(
          input.accountId,
          runtime,
          credentials,
          allowDesktopTunnel
        )
        const sessionKey = externalSessionId || input.conversationId
        yield* client.steerTurn({ sessionKey, message: input.message })
        return { ok: true, externalSessionId: sessionKey }
      }

      return yield* Effect.fail(
        new RemoteRuntimeError(
          `Mid-turn steering is not supported for runtime kind "${runtime.kind}".`,
          400,
          "unsupported_runtime"
        )
      )
    })

  const cancelTurn: RemoteRuntimeAdapterApi["cancelTurn"] = (input) =>
    Effect.gen(function*() {
      if (input.turnId && activeAbortControllers.has(input.turnId)) {
        activeAbortControllers.get(input.turnId)!.abort()
        activeAbortControllers.delete(input.turnId)
      }

      const runtime = yield* resolveRuntime(input.accountId, input.runtimeId, input.runtime)
      const credentials = yield* resolveCredentials({
        accountId: input.accountId,
        runtime,
        sessionId: input.conversationId,
        secretRef: input.secretRef
      })
      const binding = bindingsByConvKey.get(convBindKey(input.accountId, input.conversationId))

      if (runtime.kind === "remote_api" && runtime.transportConfig.kind === "remote_api") {
        const sessionId = input.externalSessionId?.trim() || binding?.externalSessionId
        if (!sessionId) return { cancelled: false }
        const devin = makeDevinCloudClient({
          baseUrl: runtime.transportConfig.baseUrl,
          credentials,
          extraHeaders: runtime.transportConfig.extraHeaders,
          fetchImpl: deps.fetchImpl,
          allowLoopbackForTest: deps.allowLoopbackForTest
        })
        const res = yield* devin.cancelSession(sessionId)
        return { cancelled: res.cancelled }
      }

      if (runtime.kind === "a2a" && runtime.transportConfig.kind === "a2a") {
        const taskId =
          input.externalTaskId?.trim() || input.externalSessionId?.trim() || binding?.externalSessionId
        if (!taskId) return { cancelled: false }
        const a2a = makeA2aAgentClient({
          baseUrl: runtime.transportConfig.baseUrl,
          credentials,
          extraHeaders: runtime.transportConfig.extraHeaders,
          fetchImpl: deps.fetchImpl,
          allowLoopbackForTest: deps.allowLoopbackForTest
        })
        const sink = makeEventSink({
          accountId: input.accountId,
          conversationId: input.conversationId,
          turnId: input.turnId ?? makeTurnId(),
          defaultSourceDevice: "a2a-agent",
          threadTitle: runtime.displayName
        })
        const res = yield* a2a.cancelTask({ taskId, sink })
        return { cancelled: res.state === "canceled" }
      }

      return { cancelled: true }
    })

  const respondApproval: RemoteRuntimeAdapterApi["respondApproval"] = (input) =>
    Effect.gen(function*() {
      const runtime = yield* resolveRuntime(input.accountId, input.runtimeId, input.runtime)
      const decision = input.approved ? (input.option?.trim() || "allow_once") : "deny"
      const turnId = input.turnId?.trim() || makeTurnId()

      const sink = makeEventSink({
        accountId: input.accountId,
        conversationId: input.conversationId,
        turnId,
        defaultSourceDevice: `remote:${runtime.kind}`,
        threadTitle: runtime.displayName
      })

      // 1. OpenClaw WS Gateway approval round-trip (`approval.respond`)
      if (runtime.kind === "remote_ws" && runtime.transportConfig.kind === "remote_ws") {
        const tracked =
          (input.approvalId ? pendingOpenClawApprovals.get(input.approvalId) : undefined) ??
          (input.ticket !== undefined
            ? pendingOpenClawApprovals.get(`ticket:${input.conversationId}:${input.ticket}`)
            : undefined)

        let ack: OpenClawApprovalAck
        if (tracked && tracked.accountId === input.accountId) {
          ack = yield* tracked.client.respondApproval({
            approvalId: tracked.approval.approvalId,
            ticket: tracked.approval.ticket,
            approved: input.approved,
            option: input.option,
            reason: input.reason,
            sink
          })
          pendingOpenClawApprovals.delete(tracked.approval.approvalId)
          pendingOpenClawApprovals.delete(
            `ticket:${tracked.conversationId}:${tracked.approval.ticket}`
          )
          return {
            ok: ack.ok,
            runtimeId: runtime.runtimeId,
            runtimeKind: runtime.kind,
            conversationId: input.conversationId,
            approved: input.approved,
            decision: ack.decision,
            approvalId: tracked.approval.approvalId,
            ticket: tracked.approval.ticket
          }
        }

        if (!input.approvalId) {
          return yield* Effect.fail(
            new RemoteRuntimeError(
              "No matching pending OpenClaw approval found (provide approvalId or active ticket).",
              404,
              "not_found"
            )
          )
        }

        const credentials = yield* resolveCredentials({
          accountId: input.accountId,
          runtime,
          sessionId: input.conversationId,
          secretRef: input.secretRef
        })
        const allowDesktopTunnel = yield* checkDesktopBridgeTunnelAllowed(input.accountId, runtime)
        const client = yield* getOrCreateOpenClawClient(
          input.accountId,
          runtime,
          credentials,
          allowDesktopTunnel
        )
        ack = yield* client.respondApproval({
          approvalId: input.approvalId,
          ticket: input.ticket,
          approved: input.approved,
          option: input.option,
          reason: input.reason,
          sink
        })
        return {
          ok: ack.ok,
          runtimeId: runtime.runtimeId,
          runtimeKind: runtime.kind,
          conversationId: input.conversationId,
          approved: input.approved,
          decision: ack.decision,
          approvalId: input.approvalId,
          ...(input.ticket !== undefined ? { ticket: input.ticket } : {})
        }
      }

      // 2. Devin blocked question / approval reply (`POST /v3/sessions/:id/message`)
      if (runtime.kind === "remote_api" && runtime.transportConfig.kind === "remote_api") {
        const binding = bindingsByConvKey.get(convBindKey(input.accountId, input.conversationId))
        const sessionId = input.externalSessionId?.trim() || binding?.externalSessionId
        if (!sessionId) {
          return yield* Effect.fail(
            new RemoteRuntimeError(
              "No Devin session bound to this conversation for approval response.",
              404,
              "not_found"
            )
          )
        }
        const credentials = yield* resolveCredentials({
          accountId: input.accountId,
          runtime,
          sessionId: input.conversationId,
          secretRef: input.secretRef
        })
        const devin = makeDevinCloudClient({
          baseUrl: runtime.transportConfig.baseUrl,
          credentials,
          extraHeaders: runtime.transportConfig.extraHeaders,
          fetchImpl: deps.fetchImpl,
          allowLoopbackForTest: deps.allowLoopbackForTest
        })
        const messageText =
          input.answerText?.trim() ||
          input.reason?.trim() ||
          (input.approved ? `Approved (${decision})` : "Denied")
        yield* devin.sendMessage(sessionId, messageText)
        yield* sink.emitEvent(
          {
            kind: "approval",
            approvalStatus: input.approved ? "approved" : "denied",
            ...(input.ticket !== undefined ? { ticket: input.ticket } : {}),
            text: messageText,
            toolArgs: sessionId
          },
          { sourceDevice: "devin-cloud" }
        )
        return {
          ok: true,
          runtimeId: runtime.runtimeId,
          runtimeKind: runtime.kind,
          conversationId: input.conversationId,
          approved: input.approved,
          decision,
          ...(input.ticket !== undefined ? { ticket: input.ticket } : {})
        }
      }

      // 3. A2A input-required reply
      if (runtime.kind === "a2a" && runtime.transportConfig.kind === "a2a") {
        const binding = bindingsByConvKey.get(convBindKey(input.accountId, input.conversationId))
        const taskId =
          input.externalTaskId?.trim() || input.externalSessionId?.trim() || binding?.externalSessionId
        if (!taskId) {
          return yield* Effect.fail(
            new RemoteRuntimeError(
              "No A2A task bound to this conversation for input response.",
              404,
              "not_found"
            )
          )
        }
        const credentials = yield* resolveCredentials({
          accountId: input.accountId,
          runtime,
          sessionId: input.conversationId,
          secretRef: input.secretRef
        })
        const a2a = makeA2aAgentClient({
          baseUrl: runtime.transportConfig.baseUrl,
          credentials,
          extraHeaders: runtime.transportConfig.extraHeaders,
          fetchImpl: deps.fetchImpl,
          allowLoopbackForTest: deps.allowLoopbackForTest
        })
        const replyText =
          input.answerText?.trim() ||
          input.reason?.trim() ||
          (input.approved ? `Approved (${decision})` : "Denied")
        yield* sink.emitEvent(
          {
            kind: "approval",
            approvalStatus: input.approved ? "approved" : "denied",
            ...(input.ticket !== undefined ? { ticket: input.ticket } : {}),
            text: replyText,
            toolArgs: taskId
          },
          { sourceDevice: "a2a-agent" }
        )
        if (!input.approved) {
          yield* a2a.cancelTask({ taskId, sink })
        } else {
          yield* a2a.sendTaskSubscribe({
            taskId,
            sessionId: input.conversationId,
            message: replyText,
            threadTitle: runtime.displayName,
            sink
          })
        }
        return {
          ok: true,
          runtimeId: runtime.runtimeId,
          runtimeKind: runtime.kind,
          conversationId: input.conversationId,
          approved: input.approved,
          decision,
          ...(input.ticket !== undefined ? { ticket: input.ticket } : {})
        }
      }

      return yield* Effect.fail(
        new RemoteRuntimeError(
          `Approval responses are not supported for runtime kind "${runtime.kind}".`,
          400,
          "unsupported_runtime"
        )
      )
    })

  const discoverAgentCard: RemoteRuntimeAdapterApi["discoverAgentCard"] = (input) =>
    Effect.gen(function*() {
      let baseUrl = input.baseUrl?.trim()
      let credentials: ResolvedRemoteCredentials = {}
      let extraHeaders: Readonly<Record<string, string>> | undefined

      if (input.runtime || input.runtimeId) {
        const runtime = yield* resolveRuntime(
          input.accountId,
          input.runtimeId ?? input.runtime!.runtimeId,
          input.runtime
        )
        if (!baseUrl) {
          if (
            runtime.transportConfig.kind === "a2a" ||
            runtime.transportConfig.kind === "remote_api" ||
            runtime.transportConfig.kind === "openai_compat"
          ) {
            baseUrl = runtime.transportConfig.baseUrl
            extraHeaders = runtime.transportConfig.extraHeaders
          } else if (runtime.transportConfig.kind === "acp_http") {
            baseUrl = runtime.transportConfig.endpointUrl
            extraHeaders = runtime.transportConfig.headers
          }
        }
        credentials = yield* resolveCredentials({
          accountId: input.accountId,
          runtime,
          secretRef: input.secretRef
        })
      }

      if (!baseUrl) {
        return yield* Effect.fail(
          new RemoteRuntimeError("A2A baseUrl is required for Agent Card discovery.", 400, "invalid_input")
        )
      }

      const client = makeA2aAgentClient({
        baseUrl,
        credentials,
        extraHeaders,
        fetchImpl: deps.fetchImpl,
        allowLoopbackForTest: deps.allowLoopbackForTest
      })
      return yield* client.discoverAgentCard()
    })

  const listOpenClawAgentsAndSessions: RemoteRuntimeAdapterApi["listOpenClawAgentsAndSessions"] = (
    input
  ) =>
    Effect.gen(function*() {
      const runtime = yield* resolveRuntime(input.accountId, input.runtimeId, input.runtime)
      const credentials = yield* resolveCredentials({
        accountId: input.accountId,
        runtime,
        secretRef: input.secretRef
      })
      const allowDesktopTunnel = yield* checkDesktopBridgeTunnelAllowed(input.accountId, runtime)
      const client = yield* getOrCreateOpenClawClient(
        input.accountId,
        runtime,
        credentials,
        allowDesktopTunnel
      )
      yield* client.connect()
      const agents = yield* client.listAgents()
      const sessions = yield* client.listSessions()
      return { agents, sessions }
    })

  const handleDevinWebhook: RemoteRuntimeAdapterApi["handleDevinWebhook"] = (input) =>
    Effect.gen(function*() {
      // Pre-parse sessionId best-effort strictly for secret & binding resolution; signature verified BEFORE any side effect!
      let peekSessionId: string | undefined
      let peekRuntimeId = input.runtimeId?.trim() || undefined
      let peekAccountId = input.accountId?.trim() || undefined
      let peekConversationId = input.conversationId?.trim() || undefined
      let peekTurnId = input.turnId?.trim() || undefined
      try {
        const parsedPreview = parseDevinWebhookPayload({
          rawBody: input.rawBody,
          payload: JSON.parse(input.rawBody),
          deliveryIdHeader: input.deliveryIdHeader
        })
        if (parsedPreview.sessionId) peekSessionId = parsedPreview.sessionId
        peekRuntimeId = peekRuntimeId ?? parsedPreview.runtimeId
        peekAccountId = peekAccountId ?? parsedPreview.accountId
        peekConversationId = peekConversationId ?? parsedPreview.conversationId
        peekTurnId = peekTurnId ?? parsedPreview.turnId
      } catch {
        // Invalid JSON will be rejected after signature verification
      }

      const binding = peekSessionId ? bindingsByExtId.get(peekSessionId) : undefined
      const resolvedRuntimeId = peekRuntimeId ?? binding?.runtimeId ?? "devin-cloud"
      const resolvedAccountId = peekAccountId ?? binding?.accountId ?? "devin-webhook"
      const resolvedConversationId =
        peekConversationId ??
        binding?.conversationId ??
        (peekSessionId
          ? makeExternalConversationId(resolvedRuntimeId, peekSessionId)
          : makeConversationId())
      const resolvedTurnId = peekTurnId ?? binding?.turnId ?? `trn_devin_${peekSessionId ?? "wh"}`

      let webhookSecret = ""
      if (deps.devinWebhookSecretResolver) {
        const resolved = yield* deps.devinWebhookSecretResolver({
          runtimeId: resolvedRuntimeId,
          sessionId: peekSessionId
        })
        if (resolved && resolved.trim().length > 0) {
          webhookSecret = resolved.trim()
        }
      }
      if (webhookSecret.length === 0) {
        webhookSecret = (process.env["OA_DEVIN_WEBHOOK_SECRET"] ?? "").trim()
      }

      if (webhookSecret.length === 0) {
        return yield* Effect.fail(
          new RemoteRuntimeError(
            "Devin webhook signing secret (OA_DEVIN_WEBHOOK_SECRET) is not configured.",
            503,
            "webhook_unconfigured"
          )
        )
      }

      // Fast-fail signature check BEFORE creating any conversation row in SessionEventStore
      if (
        !verifyDevinWebhookSignature({
          rawBody: input.rawBody,
          signatureHeader: input.signatureHeader,
          secret: webhookSecret
        })
      ) {
        return yield* Effect.fail(
          new RemoteRuntimeError(
            "Invalid Devin webhook HMAC-SHA256 signature.",
            401,
            "invalid_signature"
          )
        )
      }

      yield* deps.eventStore
        .ensureConversation(resolvedAccountId, resolvedConversationId, {
          title: binding?.title ?? (peekSessionId ? `Devin ${peekSessionId}` : "Devin Session"),
          sourceDevice: "devin-cloud"
        })
        .pipe(
          Effect.mapError(
            (err) =>
              new RemoteRuntimeError(
                `Failed to prepare webhook conversation: ${err.message}`,
                500,
                "upstream_error"
              )
          )
        )

      const sink = makeEventSink({
        accountId: resolvedAccountId,
        conversationId: resolvedConversationId,
        turnId: resolvedTurnId,
        defaultSourceDevice: "devin-cloud",
        threadTitle: binding?.title ?? (peekSessionId ? `Devin ${peekSessionId}` : "Devin Session")
      })

      const res = yield* processSignedDevinWebhook({
        rawBody: input.rawBody,
        signatureHeader: input.signatureHeader,
        deliveryIdHeader: input.deliveryIdHeader,
        secret: webhookSecret,
        webhookStateStore: deps.webhookStateStore,
        sink,
        threadTitle: binding?.title
      })

      if (res.sessionId && !binding) {
        saveBinding({
          accountId: resolvedAccountId,
          runtimeId: resolvedRuntimeId,
          runtimeKind: "remote_api",
          externalSessionId: res.sessionId,
          conversationId: resolvedConversationId,
          turnId: resolvedTurnId,
          title: `Devin ${res.sessionId}`
        })
      }

      return { ...res, conversationId: resolvedConversationId }
    })

  const syncSessions: RemoteRuntimeAdapterApi["syncExternalSessions"] = (input) =>
    Effect.gen(function*() {
      const runtime = yield* resolveRuntime(input.accountId, input.runtimeId, input.runtime)
      const credentials = yield* resolveCredentials({
        accountId: input.accountId,
        runtime,
        secretRef: input.secretRef
      })
      const allowDesktopTunnel = yield* checkDesktopBridgeTunnelAllowed(input.accountId, runtime)
      return yield* syncExternalSessions({
        accountId: input.accountId,
        runtime,
        credentials,
        store: deps.eventStore,
        fetchImpl: deps.fetchImpl,
        webSocketFactory: deps.webSocketFactory,
        acpSessionProvider: input.acpSessionProvider ?? deps.acpSessionProvider,
        limit: input.limit,
        allowLoopbackForTest: deps.allowLoopbackForTest,
        allowDesktopBridgeLoopbackTunnel: allowDesktopTunnel,
        onSessionMapped: ({ externalSessionId, conversationId, title }) => {
          saveBinding({
            accountId: input.accountId,
            runtimeId: runtime.runtimeId,
            runtimeKind: runtime.kind,
            externalSessionId,
            conversationId,
            title
          })
        }
      })
    })

  return {
    startTurn,
    steerTurn,
    cancelTurn,
    respondApproval,
    discoverAgentCard,
    listOpenClawAgentsAndSessions,
    handleDevinWebhook,
    syncExternalSessions: syncSessions,
    registerExternalSessionBinding: (binding) => Effect.sync(() => saveBinding(binding)),
    getExternalSessionBinding: (externalSessionId) =>
      Effect.sync(() => bindingsByExtId.get(externalSessionId.trim()) ?? null),
    listPendingApprovals: (accountId, conversationId) =>
      Effect.sync(() => {
        const seen = new Set<string>()
        const out: Array<OpenClawPendingApproval> = []
        for (const item of pendingOpenClawApprovals.values()) {
          if (item.accountId !== accountId) continue
          if (conversationId && item.conversationId !== conversationId) continue
          if (seen.has(item.approval.approvalId)) continue
          seen.add(item.approval.approvalId)
          out.push(item.approval)
        }
        return out
      }),
    closeAllConnections: () =>
      Effect.gen(function*() {
        for (const ctrl of activeAbortControllers.values()) {
          ctrl.abort()
        }
        activeAbortControllers.clear()
        const clients = [...openClawClients.values()]
        openClawClients.clear()
        pendingOpenClawApprovals.clear()
        for (const c of clients) {
          yield* c.close()
        }
      })
  }
}

export interface RemoteRuntimeAdapterLayerOptions {
  readonly fetchImpl?: typeof fetch | undefined
  readonly webSocketFactory?: OpenClawWebSocketFactory | undefined
  readonly credentialResolver?: RemoteCredentialResolver | undefined
  readonly acpSessionProvider?: AcpExternalSessionProvider | undefined
  readonly devinWebhookSecretResolver?: RemoteRuntimeAdapterDeps["devinWebhookSecretResolver"]
  readonly allowLoopbackForTest?: boolean | undefined
}

export class RemoteRuntimeAdapter extends Context.Service<
  RemoteRuntimeAdapter,
  RemoteRuntimeAdapterApi
>()("openagents/RemoteRuntimeAdapter") {
  static readonly make = makeRemoteRuntimeAdapter

  static readonly makeLayer = (
    opts: RemoteRuntimeAdapterLayerOptions = {}
  ): Layer.Layer<
    RemoteRuntimeAdapter,
    never,
    AgentRuntimeStore | SessionEventStore | MobilePushService | GitHubWebhookStateStore
  > =>
    Layer.effect(
      RemoteRuntimeAdapter,
      Effect.gen(function*() {
        const runtimeStore = yield* AgentRuntimeStore
        const eventStore = yield* SessionEventStore
        const mobilePush = yield* MobilePushService
        const webhookStateStore = yield* GitHubWebhookStateStore
        const secretRegistryOpt = yield* Effect.serviceOption(SecretProviderRegistry)
        const providerAccountsOpt = yield* Effect.serviceOption(ProviderAccountService)
        const desktopHostHubOpt = yield* Effect.serviceOption(DesktopHostHub)

        return RemoteRuntimeAdapter.of(
          makeRemoteRuntimeAdapter({
            runtimeStore,
            eventStore,
            mobilePush,
            webhookStateStore,
            ...(Option.isSome(secretRegistryOpt)
              ? { secretRegistry: secretRegistryOpt.value }
              : {}),
            ...(Option.isSome(providerAccountsOpt)
              ? { providerAccounts: providerAccountsOpt.value }
              : {}),
            ...(Option.isSome(desktopHostHubOpt)
              ? { desktopHostHub: desktopHostHubOpt.value }
              : {}),
            ...opts
          })
        )
      })
    )

  static readonly layerLive = RemoteRuntimeAdapter.makeLayer()
}
