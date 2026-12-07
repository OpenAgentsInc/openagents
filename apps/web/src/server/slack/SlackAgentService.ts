// Firm reason: 1 (Effect v4 SlackAgentService control-plane API composing SlackAgentStore, SlackEventProcessor, SlackTurnBridge, and SlackSocketModeManager).
import { randomUUID } from "node:crypto"
import { Context, Effect, Layer } from "effect"
import { verifySlackRequestSignature } from "@openagentsinc/shared/node/slack-signature.ts"
import {
  buildOpenAgentsSlackAppManifest,
  type ConnectSlackWorkspaceRequest,
  DEFAULT_AMBIENT_WINDOW_MESSAGES,
  DEFAULT_CHANNEL_MONTHLY_BUDGET_USD_MICROS,
  DEFAULT_TEAM_MONTHLY_BUDGET_USD_MICROS,
  type SendSlackTestMessageRequest,
  type SlackChannelBinding,
  type SlackExecutionTarget,
  type SlackManifestResponse,
  type SlackSocketControlRequest,
  type SlackTransportMode,
  type SlackWorkspaceConnection,
  type TeamSlackOverviewResponse,
  type UpsertSlackChannelBindingRequest
} from "@openagentsinc/shared/slack-agent.ts"
import { canManageTeamRole } from "@openagentsinc/shared/teams-projects.ts"
import {
  ConvexAdminClient,
  resolveConvexAdminEnv,
  type ConvexAdminClientApi
} from "../ConvexAdminClient.ts"
import { resolveCleanOrigin } from "../interactionDelivery.ts"
import { InteractionService, type InteractionServiceApi } from "../InteractionService.ts"
import { ProjectWorkspaceStore, type ProjectWorkspaceStoreApi } from "../ProjectWorkspaceStore.ts"
import {
  buildProviderVaultKeyRingFromEnv,
  type ProviderVaultKeyRing
} from "../ProviderVaultCrypto.ts"
import { SessionEventStore, type SessionEventStoreApi } from "../SessionEventStore.ts"
import { SessionHub } from "../SessionHub.ts"
import { TeamProjectStore, type TeamProjectStoreApi } from "../TeamProjectStore.ts"
import {
  currentUtcMonthKey,
  makeSlackAgentStore,
  SlackAgentServiceError,
  type StoredWorkspaceDoc,
  toPublicChannel
} from "./SlackAgentStore.ts"
import { makeSlackEventProcessor } from "./SlackEventProcessor.ts"
import {
  makeSlackSocketModeManager,
  type SlackSocketModeManager,
  type WebSocketFactory
} from "./SlackSocketModeManager.ts"
import {
  makeSlackTurnBridge,
  probeAgentQSidecarStatus,
  type SlackTurnExecutionInput,
  type SlackTurnExecutionOutcome
} from "./SlackTurnBridge.ts"
import {
  makeSlackWebApiClient,
  type SlackWebApiClient
} from "./SlackWebApiClient.ts"
import {
  makeSlackActionReviewer,
  type SlackActionReviewer
} from "./SlackActionReviewer.ts"
import {
  makeSlackCodeUpkeepService,
  type SlackCodeUpkeepService
} from "./SlackCodeUpkeepService.ts"
import {
  makeSlackWatchesAndAutomationsService,
  type SlackWatchesAndAutomationsService
} from "./SlackWatchesAndAutomations.ts"
import {
  makeSlackCredentialProxy,
  type SlackCredentialProxy
} from "./SlackCredentialProxy.ts"
import {
  makeSlackWorkspaceSnapshotsAndCacheService,
  type SlackWorkspaceSnapshotsAndCacheService
} from "./SlackWorkspaceSnapshotsAndCache.ts"
import {
  makeSlackMemoryLifecycleService,
  type SlackMemoryLifecycleService
} from "./SlackMemoryAndSurfaces.ts"
import {
  makeSlackObjectLinksAndAnalyticsService,
  type SlackObjectLinksAndAnalyticsService
} from "./SlackObjectLinksAndAnalytics.ts"
import { SLACK_CURATED_PROVIDER_CATALOG } from "@openagentsinc/shared/slack-provider-catalog.ts"

export { SlackAgentServiceError }

export interface SlackAgentServiceOptions {
  readonly convexClient?: ConvexAdminClientApi | null | undefined
  readonly keyRing?: ProviderVaultKeyRing | undefined
  readonly slackApi?: SlackWebApiClient | undefined
  readonly fetchImpl?: typeof fetch | undefined
  readonly webSocketFactory?: WebSocketFactory | undefined
  readonly autoReconnectSocket?: boolean | undefined
  readonly customTurnRunner?: ((input: SlackTurnExecutionInput) => Promise<SlackTurnExecutionOutcome>) | undefined
  readonly publicOrigin?: string | undefined
  readonly oauthClientId?: string | undefined
  readonly oauthClientSecret?: string | undefined
  readonly allowedDomains?: ReadonlyArray<string> | undefined
  readonly allowedBotUserIds?: ReadonlyArray<string> | undefined
  readonly autoJoinNewChannels?: boolean | undefined
}

export interface SlackAgentServiceApi {
  readonly getTeamOverview: (
    accountId: string,
    teamId: string,
    requestOrigin?: string | undefined
  ) => Effect.Effect<TeamSlackOverviewResponse, SlackAgentServiceError>
  readonly getAppManifest: (
    accountId: string,
    teamId: string,
    requestOrigin?: string | undefined
  ) => Effect.Effect<SlackManifestResponse, SlackAgentServiceError>
  readonly connectWorkspace: (
    accountId: string,
    teamId: string,
    req: ConnectSlackWorkspaceRequest,
    requestOrigin?: string | undefined
  ) => Effect.Effect<TeamSlackOverviewResponse, SlackAgentServiceError>
  readonly controlSocketMode: (
    accountId: string,
    teamId: string,
    req: SlackSocketControlRequest,
    requestOrigin?: string | undefined
  ) => Effect.Effect<TeamSlackOverviewResponse, SlackAgentServiceError>
  readonly disconnectWorkspace: (
    accountId: string,
    teamId: string
  ) => Effect.Effect<{ readonly disconnected: boolean }, SlackAgentServiceError>
  readonly syncChannels: (
    accountId: string,
    teamId: string,
    requestOrigin?: string | undefined
  ) => Effect.Effect<TeamSlackOverviewResponse, SlackAgentServiceError>
  readonly upsertChannelBinding: (
    accountId: string,
    teamId: string,
    slackChannelId: string,
    req: UpsertSlackChannelBindingRequest
  ) => Effect.Effect<SlackChannelBinding, SlackAgentServiceError>
  readonly sendTestMessage: (
    accountId: string,
    teamId: string,
    req: SendSlackTestMessageRequest
  ) => Effect.Effect<{ readonly ok: boolean; readonly channel: string; readonly ts: string }, SlackAgentServiceError>
  readonly exportComplianceJsonl: (
    accountId: string,
    teamId: string
  ) => Effect.Effect<string, SlackAgentServiceError>
  readonly buildOAuthInstallUrl: (
    accountId: string,
    teamId: string,
    requestOrigin?: string | undefined
  ) => Effect.Effect<string, SlackAgentServiceError>
  readonly handleOAuthCallback: (
    code: string,
    state: string,
    requestOrigin?: string | undefined
  ) => Effect.Effect<{ readonly teamId: string; readonly slackTeamName: string }, SlackAgentServiceError>
  readonly handleSignedEventsWebhook: (opts: {
    readonly rawBody: string
    readonly timestampHeader?: string | undefined
    readonly signatureHeader?: string | undefined
    readonly nowSeconds?: number | undefined
  }) => Effect.Effect<Record<string, unknown>, SlackAgentServiceError>
  readonly handleSignedInteractiveWebhook: (opts: {
    readonly rawBody: string
    readonly payload: Record<string, unknown>
    readonly timestampHeader?: string | undefined
    readonly signatureHeader?: string | undefined
    readonly nowSeconds?: number | undefined
  }) => Effect.Effect<Record<string, unknown>, SlackAgentServiceError>
  readonly handleSignedSlashCommandWebhook: (opts: {
    readonly rawBody: string
    readonly params: URLSearchParams
    readonly timestampHeader?: string | undefined
    readonly signatureHeader?: string | undefined
    readonly nowSeconds?: number | undefined
  }) => Effect.Effect<Record<string, unknown>, SlackAgentServiceError>
  readonly flushPendingEvents: () => Promise<void>
  readonly shutdown: () => void
  readonly actionReviewer: SlackActionReviewer
  readonly codeUpkeep: SlackCodeUpkeepService
  readonly watchesAndAutomations: SlackWatchesAndAutomationsService
  readonly credentialProxy: SlackCredentialProxy
  readonly snapshotsAndCache: SlackWorkspaceSnapshotsAndCacheService
  readonly memoryLifecycle: SlackMemoryLifecycleService
  readonly objectLinksAndAnalytics: SlackObjectLinksAndAnalyticsService
}

export const makeSlackAgentServiceImpl = (deps: {
  readonly teamStore: TeamProjectStoreApi
  readonly workspaceStore: ProjectWorkspaceStoreApi
  readonly eventStore: SessionEventStoreApi
  readonly hub: SessionHub["Service"]
  readonly interactionService: InteractionServiceApi
  readonly options?: SlackAgentServiceOptions | undefined
}): SlackAgentServiceApi => {
  const { teamStore, workspaceStore, eventStore, hub, interactionService, options } = deps
  const convex = options?.convexClient ?? null
  const keyRing = options?.keyRing ?? buildProviderVaultKeyRingFromEnv()
  const fetchFn = options?.fetchImpl ?? fetch
  const slackApi = options?.slackApi ?? makeSlackWebApiClient({ fetchImpl: fetchFn })
  const store = makeSlackAgentStore({ convex, keyRing, teamStore, slackApi })
  const turnBridge = makeSlackTurnBridge({
    slackApi,
    hub,
    eventStore,
    fetchImpl: fetchFn,
    ...(options?.customTurnRunner ? { customTurnRunner: options.customTurnRunner } : {})
  })

  const inFlightTasks = new Set<Promise<void>>()
  const trackBg = (p: Promise<void>): void => {
    const tracked = p.catch(() => undefined).finally(() => {
      inFlightTasks.delete(tracked)
    })
    inFlightTasks.add(tracked)
  }

  const actionReviewer = makeSlackActionReviewer()
  const codeUpkeep = makeSlackCodeUpkeepService({ eventWaitMs: 30_000 })
  const watchesAndAutomations = makeSlackWatchesAndAutomationsService()
  const credentialProxy = makeSlackCredentialProxy({
    keyRing,
    signingSecret: process.env["OA_SESSION_SECRET"] ?? "oa-slack-cred-proxy-signing-secret"
  })
  for (const prov of SLACK_CURATED_PROVIDER_CATALOG) {
    if (prov.domains.length > 0) {
      credentialProxy.registerProviderManifest({
        pluginName: prov.pluginName,
        domains: prov.domains,
        userOAuthEnabled: prov.authModel !== "service_account_only"
      })
    }
  }
  const snapshotsAndCache = makeSlackWorkspaceSnapshotsAndCacheService()
  const memoryLifecycle = makeSlackMemoryLifecycleService()
  const objectLinksAndAnalytics = makeSlackObjectLinksAndAnalyticsService({
    cursorSecret: process.env["OA_SESSION_SECRET"] ?? "oa-slack-cursor-secret"
  })

  let socketManagerRef: SlackSocketModeManager | null = null
  const processor = makeSlackEventProcessor({
    store,
    slackApi,
    turnBridge,
    teamStore,
    workspaceStore,
    interactionService,
    getSocketStatus: (teamId) =>
      socketManagerRef ? socketManagerRef.getStatus(teamId) : { connected: false, lastError: null },
    fetchImpl: fetchFn,
    actionReviewer,
    watchesAndAutomations,
    credentialProxy,
    memoryLifecycle,
    ...(options?.allowedDomains ? { allowedDomains: options.allowedDomains } : {}),
    ...(options?.allowedBotUserIds ? { allowedBotUserIds: options.allowedBotUserIds } : {}),
    ...(options?.autoJoinNewChannels !== undefined ? { autoJoinNewChannels: options.autoJoinNewChannels } : {}),
    ...(options?.publicOrigin ? { publicOrigin: options.publicOrigin } : {})
  })

  const socketManager: SlackSocketModeManager = makeSlackSocketModeManager({
    slackApi,
    ...(options?.webSocketFactory ? { webSocketFactory: options.webSocketFactory } : {}),
    autoReconnect: options?.autoReconnectSocket ?? true,
    handlers: {
      onEventsApi: async (teamId, payload) => {
        const task = (async () => {
          const ws = await store.loadWorkspaceByTeam(teamId)
          if (ws) await processor.processEventsPayload(ws, payload)
        })()
        trackBg(task)
        await task
      },
      onInteractive: async (teamId, payload) => {
        const task = (async () => {
          const ws = await store.loadWorkspaceByTeam(teamId)
          if (ws) await processor.processInteractivePayload(ws, payload)
        })()
        trackBg(task)
        await task
      },
      onSlashCommand: async (teamId, params) => {
        const ws = await store.loadWorkspaceByTeam(teamId)
        if (!ws) return null
        return processor.processSlashCommand(ws, params)
      }
    }
  })
  socketManagerRef = socketManager

  const toPublicWorkspace = (doc: StoredWorkspaceDoc): SlackWorkspaceConnection => {
    const sock = socketManager.getStatus(doc.teamId)
    const month = currentUtcMonthKey()
    return {
      connectionId: doc.connectionId,
      teamId: doc.teamId,
      slackTeamId: doc.slackTeamId,
      slackTeamName: doc.slackTeamName,
      botUserId: doc.botUserId,
      botUserName: doc.botUserName,
      ...(doc.botAppId !== undefined ? { botAppId: doc.botAppId } : {}),
      transportMode: doc.transportMode,
      socketConnected: sock.connected,
      socketLastError: sock.lastError,
      hasBotToken: Boolean(doc.botTokenEnc),
      hasAppToken: Boolean(doc.appTokenEnc),
      hasSigningSecret: Boolean(doc.signingSecretEnc),
      dmPolicy: doc.dmPolicy,
      defaultExecutionTarget: doc.defaultExecutionTarget,
      defaultModel: doc.defaultModel,
      ...(doc.defaultEnvironmentId !== undefined
        ? { defaultEnvironmentId: doc.defaultEnvironmentId }
        : {}),
      teamMonthlyBudgetUsdMicros: doc.teamMonthlyBudgetUsdMicros,
      teamSpentMonthUsdMicros: doc.spentMonthKey === month ? doc.teamSpentMonthUsdMicros : 0,
      defaultChannelBudgetUsdMicros: doc.defaultChannelBudgetUsdMicros,
      createdMs: doc.createdMs,
      updatedMs: doc.updatedMs
    }
  }

  const ensureTeamAccess = (accountId: string, teamId: string, requireManage: boolean) =>
    teamStore.getTeam(accountId, teamId).pipe(
      Effect.mapError((e) => new SlackAgentServiceError(e.message, e.status)),
      Effect.flatMap((details) => {
        if (!details) return Effect.fail(new SlackAgentServiceError("Team not found", 404))
        if (requireManage && !canManageTeamRole(details.currentUserRole)) {
          return Effect.fail(
            new SlackAgentServiceError(
              "Only Team Owners or Admins can modify Slack Agent configuration",
              403
            )
          )
        }
        return Effect.succeed(details)
      })
    )

  const buildOverviewAsync = async (
    teamId: string,
    requestOrigin?: string | undefined
  ): Promise<TeamSlackOverviewResponse> => {
    const origin = resolveCleanOrigin(requestOrigin, options?.publicOrigin)
    const ws = await store.loadWorkspaceByTeam(teamId)
    const [channels, recentActivity, agentQSidecar] = await Promise.all([
      store.listTeamChannels(teamId),
      store.listActivities(teamId, 40),
      probeAgentQSidecarStatus(fetchFn)
    ])
    return {
      teamId,
      publicOrigin: origin,
      eventsWebhookUrl: `${origin}/api/webhooks/slack/events`,
      interactionsWebhookUrl: `${origin}/api/webhooks/slack/interactions`,
      commandsWebhookUrl: `${origin}/api/webhooks/slack/commands`,
      oauthInstallUrl: `${origin}/api/oauth/slack/install?teamId=${encodeURIComponent(teamId)}`,
      oauthCallbackUrl: `${origin}/api/oauth/slack/callback`,
      connection: ws ? toPublicWorkspace(ws) : null,
      channels: channels.map(toPublicChannel),
      recentActivity: [...recentActivity],
      agentQSidecar
    }
  }

  const mapCaught = (err: unknown): SlackAgentServiceError =>
    err instanceof SlackAgentServiceError
      ? err
      : new SlackAgentServiceError(err instanceof Error ? err.message : String(err), 400)

  return {
    getTeamOverview: (accountId, teamId, requestOrigin) =>
      ensureTeamAccess(accountId, teamId, false).pipe(
        Effect.flatMap(() =>
          Effect.tryPromise({
            try: () => buildOverviewAsync(teamId, requestOrigin),
            catch: mapCaught
          })
        )
      ),

    getAppManifest: (accountId, teamId, requestOrigin) =>
      ensureTeamAccess(accountId, teamId, false).pipe(
        Effect.map((details) => {
          const origin = resolveCleanOrigin(requestOrigin, options?.publicOrigin)
          return buildOpenAgentsSlackAppManifest({
            publicOrigin: origin,
            appName: `OpenAgents (${details.team.name})`.slice(0, 35),
            botDisplayName: "OpenAgents"
          })
        })
      ),

    connectWorkspace: (accountId, teamId, req, requestOrigin) =>
      ensureTeamAccess(accountId, teamId, true).pipe(
        Effect.flatMap(() =>
          Effect.tryPromise({
            try: async () => {
              const existing = await store.loadWorkspaceByTeam(teamId)
              const rawBotToken =
                req.botToken?.trim() ||
                (existing ? (store.decryptToken(existing, existing.botTokenEnc) ?? "") : "") ||
                (process.env["OA_SLACK_BOT_TOKEN"] ?? process.env["SLACK_BOT_TOKEN"] ?? "").trim()

              if (!rawBotToken) {
                throw new SlackAgentServiceError(
                  "Provide a Slack Bot User OAuth Token (xoxb-...) to pair this workspace.",
                  400
                )
              }

              const identity = await slackApi.authTest(rawBotToken)
              const now = Date.now()
              const connectionId =
                existing?.connectionId ?? `slkw_${randomUUID().replace(/-/g, "").slice(0, 20)}`

              const rawAppToken =
                req.appToken !== undefined
                  ? req.appToken.trim()
                  : (existing ? (store.decryptToken(existing, existing.appTokenEnc) ?? "") : "") ||
                    (process.env["OA_SLACK_APP_TOKEN"] ?? process.env["SLACK_APP_TOKEN"] ?? "").trim()

              const rawSigningSecret =
                req.signingSecret !== undefined
                  ? req.signingSecret.trim()
                  : (existing
                      ? (store.decryptToken(existing, existing.signingSecretEnc) ?? "")
                      : "") ||
                    (
                      process.env["OA_SLACK_SIGNING_SECRET"] ??
                      process.env["SLACK_SIGNING_SECRET"] ??
                      ""
                    ).trim()

              const botTokenEnc = store.encryptToken(teamId, connectionId, rawBotToken)
              const appTokenEnc = store.encryptToken(teamId, connectionId, rawAppToken)
              const signingSecretEnc = store.encryptToken(teamId, connectionId, rawSigningSecret)

              const sidecar = await probeAgentQSidecarStatus(fetchFn)
              const defaultTarget: SlackExecutionTarget =
                req.defaultExecutionTarget ??
                existing?.defaultExecutionTarget ??
                (sidecar.available ? "self_hosted_agent_q" : "cloud")
              const defaultModel =
                req.defaultModel?.trim() ||
                existing?.defaultModel ||
                (defaultTarget === "self_hosted_agent_q"
                  ? "agent-q/agent-q"
                  : "google/gemini-4-neon")
              const transportMode: SlackTransportMode =
                req.transportMode ??
                existing?.transportMode ??
                (rawAppToken ? "socket_and_http" : "http_only")

              const saved = await store.saveWorkspace({
                connectionId,
                teamId,
                slackTeamId: identity.slackTeamId,
                slackTeamName: identity.slackTeamName,
                botUserId: identity.botUserId,
                botUserName: identity.botUserName,
                ...(identity.botAppId ? { botAppId: identity.botAppId } : {}),
                transportMode,
                ...(botTokenEnc ? { botTokenEnc } : {}),
                ...(appTokenEnc ? { appTokenEnc } : {}),
                ...(signingSecretEnc ? { signingSecretEnc } : {}),
                keyVersion: store.keyRing.activeVersion,
                dmPolicy: req.dmPolicy ?? existing?.dmPolicy ?? "enabled",
                defaultExecutionTarget: defaultTarget,
                defaultModel,
                ...(req.defaultEnvironmentId !== undefined
                  ? req.defaultEnvironmentId.trim()
                    ? { defaultEnvironmentId: req.defaultEnvironmentId.trim() }
                    : {}
                  : existing?.defaultEnvironmentId
                    ? { defaultEnvironmentId: existing.defaultEnvironmentId }
                    : {}),
                teamMonthlyBudgetUsdMicros:
                  req.teamMonthlyBudgetUsdMicros ??
                  existing?.teamMonthlyBudgetUsdMicros ??
                  DEFAULT_TEAM_MONTHLY_BUDGET_USD_MICROS,
                teamSpentMonthUsdMicros: existing?.teamSpentMonthUsdMicros ?? 0,
                spentMonthKey: existing?.spentMonthKey ?? currentUtcMonthKey(now),
                defaultChannelBudgetUsdMicros:
                  req.defaultChannelBudgetUsdMicros ??
                  existing?.defaultChannelBudgetUsdMicros ??
                  DEFAULT_CHANNEL_MONTHLY_BUDGET_USD_MICROS,
                updatedByAccountId: accountId,
                createdMs: existing?.createdMs ?? now,
                updatedMs: now
              })

              if (rawAppToken && transportMode !== "http_only" && req.startSocketMode !== false) {
                await socketManager.startForTeam(saved.teamId, rawAppToken)
              } else if (transportMode === "http_only") {
                socketManager.stopForTeam(saved.teamId)
              }
              return buildOverviewAsync(teamId, requestOrigin)
            },
            catch: mapCaught
          })
        )
      ),

    controlSocketMode: (accountId, teamId, req, requestOrigin) =>
      ensureTeamAccess(accountId, teamId, true).pipe(
        Effect.flatMap(() =>
          Effect.tryPromise({
            try: async () => {
              const ws = await store.loadWorkspaceByTeam(teamId)
              if (!ws) throw new SlackAgentServiceError("Connect a Slack workspace first", 404)
              if (req.action === "stop") {
                socketManager.stopForTeam(teamId)
              } else {
                const appToken = store.decryptToken(ws, ws.appTokenEnc)
                if (!appToken) {
                  throw new SlackAgentServiceError(
                    "Save a Slack App-Level Token (xapp-...) to enable Socket Mode",
                    400
                  )
                }
                await socketManager.startForTeam(teamId, appToken)
              }
              return buildOverviewAsync(teamId, requestOrigin)
            },
            catch: mapCaught
          })
        )
      ),

    disconnectWorkspace: (accountId, teamId) =>
      ensureTeamAccess(accountId, teamId, true).pipe(
        Effect.flatMap(() =>
          Effect.tryPromise({
            try: async () => {
              socketManager.stopForTeam(teamId)
              await store.removeWorkspace(teamId)
              return { disconnected: true }
            },
            catch: mapCaught
          })
        )
      ),

    syncChannels: (accountId, teamId, requestOrigin) =>
      ensureTeamAccess(accountId, teamId, true).pipe(
        Effect.flatMap(() =>
          Effect.tryPromise({
            try: async () => {
              const ws = await store.loadWorkspaceByTeam(teamId)
              if (!ws) throw new SlackAgentServiceError("Slack workspace is not connected", 404)
              const botToken = store.decryptToken(ws, ws.botTokenEnc)
              if (!botToken) throw new SlackAgentServiceError("Missing Slack bot token", 400)
              const remoteChannels = await slackApi.listConversations(botToken)
              // eslint-disable-next-line no-restricted-syntax -- arch-allow-effect-run: list projects during channel sync
              const projects = await Effect.runPromise(
                teamStore
                  .listProjects(accountId, { teamId })
                  .pipe(Effect.orElseSucceed(() => []))
              )
              const defaultProjectId = projects[0]?.id ?? ""
              const now = Date.now()
              for (const rc of remoteChannels) {
                const existing = await store.loadChannel(ws.slackTeamId, rc.channelId)
                if (existing) {
                  await store.saveChannel({
                    ...existing,
                    slackChannelName: rc.name,
                    channelVisibility: rc.visibility,
                    botJoined: rc.isMember,
                    updatedMs: now
                  })
                } else {
                  await store.saveChannel({
                    bindingId: `slkb_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
                    teamId,
                    slackTeamId: ws.slackTeamId,
                    slackChannelId: rc.channelId,
                    slackChannelName: rc.name,
                    channelVisibility: rc.visibility,
                    botJoined: rc.isMember,
                    projectId: defaultProjectId,
                    agentPersonaName: ws.botUserName || "OpenAgents",
                    executionTarget: ws.defaultExecutionTarget,
                    model: ws.defaultModel,
                    ...(ws.defaultEnvironmentId
                      ? { environmentId: ws.defaultEnvironmentId }
                      : {}),
                    ambientMode: "active",
                    ambientWindowMessages: DEFAULT_AMBIENT_WINDOW_MESSAGES,
                    unmentionedCount: 0,
                    allowSlackConnectReplies: false,
                    allowGuestInvocations: false,
                    allowPersonalConnectors: true,
                    invocationPolicy: "workspace_members",
                    monthlyBudgetUsdMicros: ws.defaultChannelBudgetUsdMicros,
                    spentMonthUsdMicros: 0,
                    spentMonthKey: currentUtcMonthKey(now),
                    revision: 1,
                    updatedByAccountId: accountId,
                    createdMs: now,
                    updatedMs: now
                  })
                }
              }
              return buildOverviewAsync(teamId, requestOrigin)
            },
            catch: mapCaught
          })
        )
      ),

    upsertChannelBinding: (accountId, teamId, slackChannelId, req) =>
      ensureTeamAccess(accountId, teamId, true).pipe(
        Effect.flatMap(() =>
          Effect.tryPromise({
            try: async () => {
              const ws = await store.loadWorkspaceByTeam(teamId)
              if (!ws) throw new SlackAgentServiceError("Slack workspace is not connected", 404)
              const cleanChId = slackChannelId.trim()
              if (!cleanChId) throw new SlackAgentServiceError("Channel ID is required", 400)
              const existing = await store.loadChannel(ws.slackTeamId, cleanChId)
              const now = Date.now()
              const saved = await store.saveChannel({
                bindingId:
                  existing?.bindingId ?? `slkb_${randomUUID().replace(/-/g, "").slice(0, 20)}`,
                teamId,
                slackTeamId: ws.slackTeamId,
                slackChannelId: cleanChId,
                slackChannelName:
                  req.slackChannelName?.trim().replace(/^#/, "") ||
                  existing?.slackChannelName ||
                  cleanChId,
                channelVisibility:
                  req.channelVisibility ?? existing?.channelVisibility ?? "public",
                botJoined: req.botJoined ?? existing?.botJoined ?? false,
                projectId:
                  req.projectId !== undefined ? req.projectId.trim() : (existing?.projectId ?? ""),
                agentPersonaName:
                  req.agentPersonaName?.trim().replace(/^@/, "") ||
                  existing?.agentPersonaName ||
                  ws.botUserName ||
                  "OpenAgents",
                executionTarget:
                  req.executionTarget ?? existing?.executionTarget ?? ws.defaultExecutionTarget,
                model: req.model?.trim() || existing?.model || ws.defaultModel,
                ...(req.environmentId !== undefined
                  ? req.environmentId.trim()
                    ? { environmentId: req.environmentId.trim() }
                    : {}
                  : existing?.environmentId
                    ? { environmentId: existing.environmentId }
                    : {}),
                ambientMode: req.ambientMode ?? existing?.ambientMode ?? "active",
                ambientWindowMessages:
                  req.ambientWindowMessages ??
                  existing?.ambientWindowMessages ??
                  DEFAULT_AMBIENT_WINDOW_MESSAGES,
                unmentionedCount: existing?.unmentionedCount ?? 0,
                allowSlackConnectReplies:
                  req.allowSlackConnectReplies ?? existing?.allowSlackConnectReplies ?? false,
                allowGuestInvocations:
                  req.allowGuestInvocations ?? existing?.allowGuestInvocations ?? false,
                allowPersonalConnectors:
                  req.allowPersonalConnectors ?? existing?.allowPersonalConnectors ?? true,
                invocationPolicy:
                  req.invocationPolicy ?? existing?.invocationPolicy ?? "workspace_members",
                monthlyBudgetUsdMicros:
                  req.monthlyBudgetUsdMicros ??
                  existing?.monthlyBudgetUsdMicros ??
                  ws.defaultChannelBudgetUsdMicros,
                spentMonthUsdMicros: existing?.spentMonthUsdMicros ?? 0,
                spentMonthKey: existing?.spentMonthKey ?? currentUtcMonthKey(now),
                ...(existing?.alert75SentMonth
                  ? { alert75SentMonth: existing.alert75SentMonth }
                  : {}),
                ...(existing?.alert95SentMonth
                  ? { alert95SentMonth: existing.alert95SentMonth }
                  : {}),
                revision: (existing?.revision ?? 0) + 1,
                updatedByAccountId: accountId,
                createdMs: existing?.createdMs ?? now,
                updatedMs: now
              })
              return toPublicChannel(saved)
            },
            catch: mapCaught
          })
        )
      ),

    sendTestMessage: (accountId, teamId, req) =>
      ensureTeamAccess(accountId, teamId, true).pipe(
        Effect.flatMap(() =>
          Effect.tryPromise({
            try: async () => {
              const ws = await store.loadWorkspaceByTeam(teamId)
              if (!ws) throw new SlackAgentServiceError("Slack workspace is not connected", 404)
              const botToken = store.decryptToken(ws, ws.botTokenEnc)
              if (!botToken) throw new SlackAgentServiceError("Missing Slack bot token", 400)
              let targetChannel = req.channel.trim()
              if (targetChannel.startsWith("#")) {
                const name = targetChannel.slice(1).toLowerCase()
                const known = (await store.listTeamChannels(teamId)).find(
                  (c) => c.slackChannelName.toLowerCase() === name
                )
                if (known) {
                  targetChannel = known.slackChannelId
                } else {
                  const remote = (await slackApi.listConversations(botToken)).find(
                    (c) => c.name.toLowerCase() === name
                  )
                  if (remote) targetChannel = remote.channelId
                }
              }
              if (!targetChannel) {
                throw new SlackAgentServiceError(
                  "Enter a Slack channel ID (C...) or #channel-name",
                  400
                )
              }
              const sidecar = await probeAgentQSidecarStatus(fetchFn)
              const text =
                req.message?.trim() ||
                `*OpenAgents Slack Agent (\`@${ws.botUserName}\`) is live in ${ws.slackTeamName}!*\n` +
                  `• *Default Execution:* \`${ws.defaultExecutionTarget === "self_hosted_agent_q" ? `Self-Hosted Agent Q ($0.00${sidecar.available ? ", sidecar online" : ""})` : `Cloud (${ws.defaultModel})`}\`\n` +
                  `• *Try it now:* Reply in a thread or tag \`@${ws.botUserName} <task>\` to delegate work.`
              const posted = await slackApi.postMessage(botToken, {
                channel: targetChannel,
                text
              })
              return { ok: true, channel: posted.channel, ts: posted.ts }
            },
            catch: mapCaught
          })
        )
      ),

    exportComplianceJsonl: (accountId, teamId) =>
      ensureTeamAccess(accountId, teamId, true).pipe(
        Effect.flatMap(() =>
          Effect.tryPromise({
            try: async () => {
              const activities = await store.listActivities(teamId, 200)
              return (
                activities
                  .map((a) =>
                    JSON.stringify({
                      schema: "openagents.pro.slack_compliance.v1",
                      ...a
                    })
                  )
                  .join("\n") + (activities.length > 0 ? "\n" : "")
              )
            },
            catch: mapCaught
          })
        )
      ),

    buildOAuthInstallUrl: (accountId, teamId, requestOrigin) =>
      ensureTeamAccess(accountId, teamId, true).pipe(
        Effect.flatMap(() => {
          const clientId = (
            options?.oauthClientId ??
            process.env["OA_SLACK_CLIENT_ID"] ??
            process.env["SLACK_CLIENT_ID"] ??
            ""
          ).trim()
          if (!clientId) {
            return Effect.fail(
              new SlackAgentServiceError(
                "OA_SLACK_CLIENT_ID is not configured on this server — use Socket Mode / Token pairing in Teams -> Slack Agent.",
                400
              )
            )
          }
          const origin = resolveCleanOrigin(requestOrigin, options?.publicOrigin)
          const redirectUri = `${origin}/api/oauth/slack/callback`
          const scopes = [
            "app_mentions:read",
            "assistant:write",
            "channels:history",
            "channels:read",
            "chat:write",
            "commands",
            "files:read",
            "files:write",
            "groups:history",
            "groups:read",
            "im:history",
            "im:read",
            "im:write",
            "reactions:write",
            "users:read"
          ].join(",")
          const state = store.signOAuthState(accountId, teamId)
          const qs = new URLSearchParams({
            client_id: clientId,
            scope: scopes,
            redirect_uri: redirectUri,
            state
          })
          return Effect.succeed(`https://slack.com/oauth/v2/authorize?${qs.toString()}`)
        })
      ),

    handleOAuthCallback: (code, state, requestOrigin) =>
      Effect.tryPromise({
        try: async () => {
          const verified = store.verifyOAuthState(state)
          if (!verified) {
            throw new SlackAgentServiceError("Invalid or expired Slack OAuth state", 400)
          }
          const clientId = (
            options?.oauthClientId ??
            process.env["OA_SLACK_CLIENT_ID"] ??
            process.env["SLACK_CLIENT_ID"] ??
            ""
          ).trim()
          const clientSecret = (
            options?.oauthClientSecret ??
            process.env["OA_SLACK_CLIENT_SECRET"] ??
            process.env["SLACK_CLIENT_SECRET"] ??
            ""
          ).trim()
          if (!clientId || !clientSecret) {
            throw new SlackAgentServiceError("Slack OAuth credentials are not configured", 500)
          }
          const origin = resolveCleanOrigin(requestOrigin, options?.publicOrigin)
          const exchanged = await slackApi.exchangeOAuthV2Code({
            clientId,
            clientSecret,
            code,
            redirectUri: `${origin}/api/oauth/slack/callback`
          })
          const identity = await slackApi.authTest(exchanged.botToken).catch(() => ({
            slackTeamId: exchanged.slackTeamId,
            slackTeamName: exchanged.slackTeamName,
            botUserId: exchanged.botUserId,
            botUserName: "OpenAgents",
            ...(exchanged.appId ? { botAppId: exchanged.appId } : {})
          }))
          const existing = await store.loadWorkspaceByTeam(verified.teamId)
          const now = Date.now()
          const connectionId =
            existing?.connectionId ?? `slkw_${randomUUID().replace(/-/g, "").slice(0, 20)}`
          const botTokenEnc = store.encryptToken(
            verified.teamId,
            connectionId,
            exchanged.botToken
          )
          await store.saveWorkspace({
            connectionId,
            teamId: verified.teamId,
            slackTeamId: identity.slackTeamId,
            slackTeamName: identity.slackTeamName,
            botUserId: identity.botUserId,
            botUserName: identity.botUserName,
            ...(identity.botAppId ? { botAppId: identity.botAppId } : {}),
            transportMode: existing?.transportMode ?? "http_only",
            ...(botTokenEnc ? { botTokenEnc } : {}),
            ...(existing?.appTokenEnc ? { appTokenEnc: existing.appTokenEnc } : {}),
            ...(existing?.signingSecretEnc
              ? { signingSecretEnc: existing.signingSecretEnc }
              : {}),
            keyVersion: store.keyRing.activeVersion,
            dmPolicy: existing?.dmPolicy ?? "enabled",
            defaultExecutionTarget: existing?.defaultExecutionTarget ?? "cloud",
            defaultModel: existing?.defaultModel ?? "google/gemini-4-neon",
            ...(existing?.defaultEnvironmentId
              ? { defaultEnvironmentId: existing.defaultEnvironmentId }
              : {}),
            teamMonthlyBudgetUsdMicros:
              existing?.teamMonthlyBudgetUsdMicros ?? DEFAULT_TEAM_MONTHLY_BUDGET_USD_MICROS,
            teamSpentMonthUsdMicros: existing?.teamSpentMonthUsdMicros ?? 0,
            spentMonthKey: existing?.spentMonthKey ?? currentUtcMonthKey(now),
            defaultChannelBudgetUsdMicros:
              existing?.defaultChannelBudgetUsdMicros ??
              DEFAULT_CHANNEL_MONTHLY_BUDGET_USD_MICROS,
            updatedByAccountId: verified.accountId,
            createdMs: existing?.createdMs ?? now,
            updatedMs: now
          })
          return { teamId: verified.teamId, slackTeamName: identity.slackTeamName }
        },
        catch: mapCaught
      }),

    handleSignedEventsWebhook: (opts) =>
      Effect.tryPromise({
        try: async () => {
          let parsed: Record<string, unknown>
          try {
            parsed = JSON.parse(opts.rawBody) as Record<string, unknown>
          } catch {
            throw new SlackAgentServiceError("Invalid JSON body", 400)
          }

          if (parsed["type"] === "url_verification") {
            const envSecret = (
              process.env["OA_SLACK_SIGNING_SECRET"] ??
              process.env["SLACK_SIGNING_SECRET"] ??
              ""
            ).trim()
            if (envSecret && opts.signatureHeader) {
              const check = verifySlackRequestSignature({
                signingSecret: envSecret,
                timestampHeader: opts.timestampHeader,
                signatureHeader: opts.signatureHeader,
                rawBody: opts.rawBody,
                ...(opts.nowSeconds !== undefined ? { nowSeconds: opts.nowSeconds } : {})
              })
              if (!check.ok) {
                throw new SlackAgentServiceError(`Invalid Slack signature (${check.code})`, 401)
              }
            }
            return { challenge: String(parsed["challenge"] ?? "") }
          }

          const slackTeamId = String(parsed["team_id"] ?? "").trim()
          if (!slackTeamId) {
            throw new SlackAgentServiceError("Missing team_id in Slack event payload", 400)
          }
          const ws = await store.loadWorkspaceBySlackTeam(slackTeamId)
          if (!ws) {
            throw new SlackAgentServiceError("Slack workspace is not registered", 404)
          }
          store.verifyWebhookForWorkspace(ws, opts)
          trackBg(processor.processEventsPayload(ws, parsed))
          return { ok: true }
        },
        catch: mapCaught
      }),

    handleSignedInteractiveWebhook: (opts) =>
      Effect.tryPromise({
        try: async () => {
          const teamObj = (opts.payload["team"] ?? {}) as Record<string, unknown>
          const slackTeamId = String(teamObj["id"] ?? "").trim()
          if (!slackTeamId) {
            throw new SlackAgentServiceError(
              "Missing team.id in Slack interactive payload",
              400
            )
          }
          const ws = await store.loadWorkspaceBySlackTeam(slackTeamId)
          if (!ws) {
            throw new SlackAgentServiceError("Slack workspace is not registered", 404)
          }
          store.verifyWebhookForWorkspace(ws, opts)
          trackBg(processor.processInteractivePayload(ws, opts.payload))
          return { ok: true }
        },
        catch: mapCaught
      }),

    handleSignedSlashCommandWebhook: (opts) =>
      Effect.tryPromise({
        try: async () => {
          const slackTeamId = (opts.params.get("team_id") ?? "").trim()
          if (!slackTeamId) {
            throw new SlackAgentServiceError("Missing team_id in Slack command", 400)
          }
          const ws = await store.loadWorkspaceBySlackTeam(slackTeamId)
          if (!ws) {
            throw new SlackAgentServiceError("Slack workspace is not registered", 404)
          }
          store.verifyWebhookForWorkspace(ws, opts)
          return processor.processSlashCommand(ws, opts.params)
        },
        catch: mapCaught
      }),

    flushPendingEvents: async () => {
      while (inFlightTasks.size > 0) {
        await Promise.allSettled([...inFlightTasks])
      }
    },

    shutdown: () => {
      socketManager.stopAll()
    },

    actionReviewer,
    codeUpkeep,
    watchesAndAutomations,
    credentialProxy,
    snapshotsAndCache,
    memoryLifecycle,
    objectLinksAndAnalytics
  }
}

export class SlackAgentService extends Context.Service<
  SlackAgentService,
  SlackAgentServiceApi
>()("@openagentsinc/web/SlackAgentService") {
  static readonly layerMemory = (options?: SlackAgentServiceOptions) =>
    Layer.effect(
      SlackAgentService,
      Effect.gen(function*() {
        const teamStore = yield* TeamProjectStore
        const workspaceStore = yield* ProjectWorkspaceStore
        const eventStore = yield* SessionEventStore
        const hub = yield* SessionHub
        const interactionService = yield* InteractionService
        return makeSlackAgentServiceImpl({
          teamStore,
          workspaceStore,
          eventStore,
          hub,
          interactionService,
          options
        })
      })
    )

  static readonly layerFromEnv = Layer.effect(
    SlackAgentService,
    Effect.gen(function*() {
      const teamStore = yield* TeamProjectStore
      const workspaceStore = yield* ProjectWorkspaceStore
      const eventStore = yield* SessionEventStore
      const hub = yield* SessionHub
      const interactionService = yield* InteractionService
      const convexEnv = resolveConvexAdminEnv()
      const convexClient = convexEnv ? ConvexAdminClient.make(convexEnv) : null
      return makeSlackAgentServiceImpl({
        teamStore,
        workspaceStore,
        eventStore,
        hub,
        interactionService,
        options: { convexClient }
      })
    })
  )
}
