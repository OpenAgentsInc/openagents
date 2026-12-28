/// <reference types="effect/ui/html/HtmlServerViteDocument" />
import { HtmlServer } from "effect/ui/html"
import { layerHttp } from "effect/ui/html/HtmlServerHttp"
import { Router } from "effect/ui"
import { Context, Effect, Layer, Scope, Stream } from "effect"
import { HttpRouter, HttpServer, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { isAdminEmail } from "@openagentsinc/shared/admin.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { document } from "virtual:effect/ui/document"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { BrowserSessionQueriesSsr } from "../client/queries/BrowserSessionQueries.ts"
import { DesktopQueriesWeb } from "../client/queries/DesktopQueries.ts"
import { DiagnosticsQueriesSsr } from "../client/queries/DiagnosticsQueries.ts"
import {
  PublicGraphQuery,
  PublicProjectQuery,
  PublicTeamQuery
} from "../client/queries/PublicProjectQueries.ts"
import { ProviderAccountQueriesSsr } from "../client/queries/ProviderAccountQueries.ts"
import { RuntimeQueriesSsr } from "../client/queries/RuntimeQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  ConversationsQuery,
  ConversationsStreamQuery,
  DesktopHostsQuery,
  EnvironmentsQuery,
  HealthQuery,
  IntrospectQuery,
  NetworkUsageQuery,
  TeamDetailsQuery,
  TeamsQuery,
  UsageSummaryQuery
} from "../client/queries/WorkspaceQueries.ts"
import { WorkspaceDiffQuery, WorkspaceFileQuery, WorkspaceTreeQuery } from "../client/queries/WorkspaceFileQueries.ts"
import { PlatformCapabilitiesQuery } from "../client/services/PlatformCapabilities.ts"
import { McpGatewayRoutes, McpGatewayServicesLive } from "../mcp/GatewayRoutes.ts"
import { McpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { AcpRegistryService } from "./AcpRegistryService.ts"
import { AgentDeviceAuthService } from "./AgentDeviceAuthService.ts"
import { AgentSelfRegistrationService } from "./AgentSelfRegistrationService.ts"
import { AgentReadyRoutes } from "./AgentReadyRoutes.ts"
import { AgentRuntimeStore } from "./AgentRuntimeStore.ts"
import { ApiRoutes } from "./apiRoutes.ts"
import { AtifPrivacyService } from "./AtifPrivacyService.ts"
import { Auth, resolvePrincipalSessionId } from "./Auth.ts"
import { BrowserSessionVault } from "./BrowserSessionVault.ts"
import { makeChatAuthGuard } from "./chatAuthGuard.ts"
import { PrereleaseGateConfig, resolvePrereleaseSurfaceState } from "./prereleaseGate.ts"
import { resolveLaunchV1CreditGateState } from "./launchStarterCredits.ts"
import { ConversationImportUploadStore } from "./ConversationImportUploadStore.ts"
import { CreditLedgerService } from "./CreditLedgerService.ts"
import { DataBrokerService } from "./dataBroker/DataBrokerService.ts"
import { ExplorerLedgerService } from "./explorer/ExplorerLedgerService.ts"
import { ExplorerRelayIngestor } from "./explorer/ExplorerRelayIngestor.ts"
import { EncryptionKeyService } from "./crypto/EncryptionKeyService.ts"
import { DesktopHostHub } from "./DesktopHostHub.ts"
import { GatewayV1Service } from "./GatewayV1Service.ts"
import { DocumentText } from "./DocumentText.ts"
import { EnvironmentStore } from "./EnvironmentStore.ts"
import { GitHubConnectionStore } from "./GitHubConnectionStore.ts"
import { GitHubPrService } from "./GitHubPrService.ts"
import { GitHubWebhookStateStore } from "./GitHubWebhookService.ts"
import { GitPushHookGuard } from "./GitPushHookGuard.ts"
import { GoalVerifier } from "./GoalVerifier.ts"
import {
  AuthProviderService,
  HostedCatalogOverlay,
  HostedQuotaAndAbusePolicy,
  SandboxProvisionerService
} from "./hosted/HostedSeams.ts"
import { HybridOffloadRouter } from "./HybridOffloadRouter.ts"
import { OpenAgentsCloudRouter } from "./OpenAgentsCloudRouter.ts"
import { ManagedPolicy } from "./ManagedPolicy.ts"
import { MemoryLedgerStore } from "./MemoryLedgerStore.ts"
import { MeshService } from "./MeshService.ts"
import { NostrIdentityService } from "./NostrIdentityService.ts"
import { PreviewService } from "./PreviewService.ts"
import { PublicProjectService } from "./PublicProjectService.ts"
import { ProviderAccountService } from "./ProviderAccountService.ts"
import { AuthRateLimitStore } from "./RateLimitService.ts"
import { AgentDeviceAuthRoutes } from "./routes/agentDeviceAuthRoutes.ts"
import { AgentSelfRegistrationRoutes } from "./routes/agentSelfRegistrationRoutes.ts"
import { AuthWorkosRoutes } from "./routes/authWorkosRoutes.ts"
import { BrowserSessionRoutes } from "./routes/browserSessionRoutes.ts"
import { ComposerRoutes } from "./routes/composerRoutes.ts"
import { ConversationSyncRoutes } from "./routes/conversationSyncRoutes.ts"
import { DataBrokerRoutes } from "./routes/dataBrokerRoutes.ts"
import { DesktopHostRoutes } from "./routes/desktopHostRoutes.ts"
import { DiagnosticsRoutes } from "./routes/diagnosticsRoutes.ts"
import { EarnBugReportService } from "./routes/earnBugReportRoutes.ts"
import { EncryptionRoutes } from "./routes/encryptionRoutes.ts"
import { GithubAuthRoutes } from "./routes/githubAuthRoutes.ts"
import { HandoffRoutes } from "./routes/handoffRoutes.ts"
import { OpenAgentsHandoffRoutes } from "./routes/openagentsHandoffRoutes.ts"
import { InferenceRoutes } from "./routes/inferenceRoutes.ts"
import { MemoryChatInternalRoutes } from "./routes/memoryChatInternalRoutes.ts"
import { MeshRoutes } from "./routes/meshRoutes.ts"
import { StatusRoutes } from "./routes/statusRoutes.ts"
import { DeclaudeRoutes } from "./routes/declaudeRoutes.ts"
import { dispatchEffuseSyncRpc } from "./routes/effuseSyncRpcDispatch.ts"
import { SyncRpcHttpError } from "./routes/effuseSyncRpcDispatchPart2.ts"
import { EffuseSyncRpcRoutes } from "./routes/effuseSyncRpcRoutes.ts"
import { EffuseTpsRoutes } from "./routes/effuseTpsRoutes.ts"
import { StatusTelemetryServiceLive } from "./StatusTelemetryService.ts"
import { StripeCreditsRoutes } from "./routes/stripeCreditsRoutes.ts"
import { VoiceClusterRoutes } from "./routes/voiceClusterRoutes.ts"
import { EmbeddingsRoutes } from "./routes/embeddingsRoutes.ts"
import { ExplorerRoutes } from "./routes/explorerRoutes.ts"
import { ImageGenerationRoutes } from "./routes/imageGenerationRoutes.ts"
import { GatewayV1Routes } from "./routes/gatewayV1Routes.ts"
import { SyncPromoteRoutes } from "./routes/syncPromoteRoutes.ts"
import { NostrIdentityRoutes } from "./routes/nostrIdentityRoutes.ts"
import { ManagedToolGatewayService } from "./routes/managedToolGatewayRoutes.ts"
import { PluginClearingRoutes, PluginClearingService } from "./routes/pluginClearingRoutes.ts"
import { CloudAgentService } from "./sandboxCloudAgents.ts"
import { ProjectsRoutes } from "./routes/projectsRoutes.ts"
import { ProviderAccountRoutes } from "./routes/providerAccountRoutes.ts"
import { ProviderExecutionRoutes } from "./routes/providerExecutionRoutes.ts"
import { PublicProjectRoutes } from "./routes/publicProjectRoutes.ts"
import { RemoteRuntimeRoutes } from "./routes/remoteRuntimeRoutes.ts"
import { RuntimeRoutes } from "./routes/runtimeRoutes.ts"
import { SecretRoutes } from "./routes/secretRoutes.ts"
import { SessionControlRoutes } from "./routes/sessionControlRoutes.ts"
import { CloudMirrorRoutes } from "./routes/cloudMirrorRoutes.ts"
import { ShareRoutes } from "./routes/shareRoutes.ts"
import { TeamsRoutes } from "./routes/teamsRoutes.ts"
import { ThreadHygieneRoutes } from "./routes/threadHygieneRoutes.ts"
import { TraceRoutes } from "./routes/traceRoutes.ts"
import { UpdateRoutes } from "./routes/updateRoutes.ts"
import { WebReaderRoutes } from "./routes/webReaderRoutes.ts"
import { WorkbenchRoutes } from "./routes/workbenchRoutes.ts"
import { WorkspaceProxyRoutes } from "./routes/workspaceProxyRoutes.ts"
import { RemoteRuntimeAdapter } from "./runtimes/index.ts"
import { WorkerBackend } from "./SandboxBridge.ts"
import { SecretProviderRegistryLiveFromEnv } from "./secrets/OnePasswordSecretProvider.ts"
import { SessionEventStore } from "./SessionEventStore.ts"
import { SessionHub } from "./SessionHub.ts"
import { SessionUploadStore } from "./SessionUploadStore.ts"
import {
  makeGitHubSourceControlDriver,
  makeGitLabSourceControlDriver,
  SourceControlRegistry
} from "./sourceControl/index.ts"
import { SyncTokenService } from "./SyncTokenService.ts"
import { TeamEmailService } from "./TeamEmailService.ts"
import { TeamProjectStore } from "./TeamProjectStore.ts"
import { DevSeedFixtureLayer } from "./devSeedFixtureHelpers.ts"
import {
  attachOpenAgentsEffuseWebSocket,
  bindServerLayerEffuseRuntime,
  createEffuseWebSyncRuntime,
  EffuseWebSyncRuntimeService,
  getServerLayerEffuseRuntime,
  type EffuseWebSyncRuntime
} from "./effuseRealtimeRuntime.ts"
import { CloudMirrorStore } from "./CloudMirrorStore.ts"
import { SharedSessionStore } from "./SharedSessionStore.ts"
import { TraceArchiveStore } from "./TraceArchiveStore.ts"
import { UrlReaderService } from "./UrlReaderService.ts"
import { WorkOSService } from "./WorkOSContract.ts"
import { WorkspaceBrowserCdpRunner } from "./WorkspaceBrowserCdpRunner.ts"
import { WorkspaceService } from "./WorkspaceService.ts"

export {
  attachOpenAgentsEffuseWebSocket,
  createEffuseWebSyncRuntime,
  dispatchEffuseSyncRpc,
  EffuseWebSyncRuntimeService,
  getServerLayerEffuseRuntime,
  SyncRpcHttpError,
  type EffuseWebSyncRuntime
}

export interface OpenAgentsServerOverrides {
  readonly effuseRuntime?: EffuseWebSyncRuntime | undefined
  readonly env?: Readonly<Record<string, string | undefined>> | undefined
  readonly workosLayer?: Layer.Layer<WorkOSService> | undefined
  readonly teamEmailLayer?: Layer.Layer<TeamEmailService> | undefined
  readonly authProviderLayer?: Layer.Layer<AuthProviderService> | undefined
  readonly sandboxProvisionerLayer?: Layer.Layer<SandboxProvisionerService> | undefined
  readonly quotaPolicyLayer?: Layer.Layer<HostedQuotaAndAbusePolicy> | undefined
  readonly catalogOverlayLayer?: Layer.Layer<HostedCatalogOverlay> | undefined
  readonly prereleaseDefault?: boolean | undefined
  readonly apiConsoleDefault?: boolean | undefined
  readonly simpleDec14LaunchDefault?: boolean | undefined
}

export const createOpenAgentsServerLayer = (overrides: OpenAgentsServerOverrides = {}) => {
  const effuseSyncRuntime =
    overrides.effuseRuntime ?? createEffuseWebSyncRuntime({ env: overrides.env })
  const SharedEffuseSyncLayer = effuseSyncRuntime.layer
  const workosLayer = overrides.workosLayer ?? WorkOSService.layerFromEnv
  const teamEmailLayer = overrides.teamEmailLayer ?? TeamEmailService.layerFromEnv
  const authProviderLayer =
    overrides.authProviderLayer ?? AuthProviderService.layerFromWorkOS.pipe(Layer.provide(workosLayer))
  const sandboxProvisionerLayer =
    overrides.sandboxProvisionerLayer ?? SandboxProvisionerService.layerOpenSelfHost
  const quotaPolicyLayer = overrides.quotaPolicyLayer ?? HostedQuotaAndAbusePolicy.layerSelfHost
  const catalogOverlayLayer = overrides.catalogOverlayLayer ?? HostedCatalogOverlay.layerSelfHost

  const ExplorerLedgerServiceLive = ExplorerLedgerService.layerFromEnv.pipe(
    Layer.provide(SharedEffuseSyncLayer)
  )
  const ExplorerRelayIngestorLive = ExplorerRelayIngestor.layerFromEnv.pipe(
    Layer.provide(Layer.mergeAll(ExplorerLedgerServiceLive, SharedEffuseSyncLayer))
  )
  const CreditLedgerServiceLive = CreditLedgerService.layerFromEnv.pipe(
    Layer.provide(Layer.mergeAll(ExplorerLedgerServiceLive, SharedEffuseSyncLayer))
  )
  const GitHubConnectionStoreLive = GitHubConnectionStore.layerFromEnv.pipe(
    Layer.provide(SharedEffuseSyncLayer)
  )
  const EncryptionKeyServiceLive = EncryptionKeyService.layerFromEnv.pipe(
    Layer.provide(SharedEffuseSyncLayer)
  )
  const SyncTokenServiceLive = SyncTokenService.layerFromEnv.pipe(
    Layer.provide(SharedEffuseSyncLayer)
  )
  const DesktopHostHubLive = DesktopHostHub.layerFromEnv.pipe(
    Layer.provideMerge(SyncTokenServiceLive),
    Layer.provide(SharedEffuseSyncLayer)
  )
  const GatewayV1ServiceLive = GatewayV1Service.layer.pipe(
    Layer.provide(Layer.mergeAll(CreditLedgerServiceLive, SharedEffuseSyncLayer))
  )
  const MeshServiceLive = MeshService.layerFromEnv.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        CreditLedgerServiceLive,
        DesktopHostHubLive
      )
    ),
    Layer.provide(SharedEffuseSyncLayer)
  )
  const AuthLive = Layer.effect(
    Auth,
    Effect.gen(function*() {
      const mesh = yield* MeshService
      const booted = yield* effuseSyncRuntime.ensureBooted.pipe(Effect.orDie)
      return Auth.makeEffuseDb({
        ...Auth.resolveConfigFromEnv(overrides.env),
        db: booted.db,
        meshApiKeyVerifier: mesh.asApiKeyVerifier()
      })
    })
  ).pipe(Layer.provide(MeshServiceLive))

  const TeamProjectStoreLive = TeamProjectStore.layerFromEnv.pipe(
    Layer.provideMerge(EncryptionKeyServiceLive),
    Layer.provide(SharedEffuseSyncLayer)
  )

  const BindEffuseAuthLayer = Layer.effectDiscard(
    Effect.gen(function*() {
      const auth = yield* Auth
      const syncTokens = yield* SyncTokenService
      const encryption = yield* EncryptionKeyService
      effuseSyncRuntime.bindAuthServices({ auth, syncTokens, encryption })
    })
  ).pipe(
    Layer.provide(Layer.mergeAll(AuthLive, SyncTokenServiceLive, EncryptionKeyServiceLive))
  )

  const BaseStores = Layer.mergeAll(
    SharedEffuseSyncLayer,
    BindEffuseAuthLayer,
    AuthLive,
    MeshServiceLive,
    DocumentText.layer,
    GatewayV1ServiceLive,
    UrlReaderService.layerFromEnv.pipe(Layer.provide(DocumentText.layer)),
    GoalVerifier.layerFromEnv,
    EnvironmentStore.layerFromEnv,
    GitHubConnectionStoreLive,
    ExplorerLedgerServiceLive,
    ExplorerRelayIngestorLive,
    CloudMirrorStore.layerFromEnv,
    SharedSessionStore.layerFromEnv,
    CreditLedgerServiceLive,
    AuthRateLimitStore.layerFromEnv,
    GitHubWebhookStateStore.layerFromEnv,
    ProviderAccountService.layerFromEnv,
    Layer.mergeAll(
      SessionEventStore.layerFromEnv,
      SessionUploadStore.layerFromEnv.pipe(Layer.provide(DocumentText.layer)),
      MemoryLedgerStore.layerFromEnv,
      DataBrokerService.layerFromEnv.pipe(
        Layer.provideMerge(
          Layer.mergeAll(
            TraceArchiveStore.layerFromEnv.pipe(Layer.provide(SharedEffuseSyncLayer)),
            ExplorerLedgerServiceLive
          )
        )
      ),
      ConversationImportUploadStore.layerFromEnv
    ).pipe(Layer.provideMerge(EncryptionKeyServiceLive)),
    workosLayer,
    teamEmailLayer,
    authProviderLayer,
    sandboxProvisionerLayer,
    quotaPolicyLayer,
    catalogOverlayLayer,
    WorkerBackend.layerFromEnv,
    DesktopHostHubLive,
    TeamProjectStoreLive,
    AgentDeviceAuthService.layerFromEnv.pipe(
      Layer.provide(
        Layer.mergeAll(
          SharedEffuseSyncLayer,
          AuthLive,
          SyncTokenServiceLive,
          TeamProjectStoreLive,
          EncryptionKeyServiceLive
        )
      )
    ),
    AgentSelfRegistrationService.layerFromEnv.pipe(
      Layer.provide(
        Layer.mergeAll(
          SharedEffuseSyncLayer,
          GitHubConnectionStoreLive,
          CreditLedgerServiceLive,
          MeshServiceLive,
          EncryptionKeyServiceLive
        )
      )
    )
  ).pipe(Layer.provideMerge(SharedEffuseSyncLayer))

  const CoreStoresWithGitHub = GitHubPrService.layer.pipe(
    Layer.provideMerge(Layer.mergeAll(BaseStores, McpGatewayServicesLive))
  )

  const SourceControlRegistryLive = Layer.effect(
    SourceControlRegistry,
    Effect.gen(function*() {
      const ghPrService = yield* GitHubPrService
      return SourceControlRegistry.make({
        github: makeGitHubSourceControlDriver({ githubPrService: ghPrService }),
        gitlab: makeGitLabSourceControlDriver()
      })
    })
  )

  const ManagedPolicyLive = ManagedPolicy.layerFromEnv.pipe(Layer.orDie)
  const BrowserSessionVaultLive = BrowserSessionVault.layerFromEnv.pipe(
    Layer.provide(Layer.mergeAll(ManagedPolicyLive, SharedEffuseSyncLayer))
  )
  const AcpRegistryLive = AcpRegistryService.layerFromEnv
  const AgentRuntimeStoreLive = AgentRuntimeStore.layerFromEnv.pipe(
    Layer.provide(Layer.mergeAll(CoreStoresWithGitHub, ManagedPolicyLive, AcpRegistryLive))
  )
  const HybridOffloadRouterLive = HybridOffloadRouter.layerLive.pipe(
    Layer.provide(Layer.mergeAll(CoreStoresWithGitHub, AgentRuntimeStoreLive))
  )
  const NostrIdentityServiceLive = NostrIdentityService.layerLive.pipe(
    Layer.provide(Layer.mergeAll(CoreStoresWithGitHub, AgentRuntimeStoreLive))
  )
  const AtifPrivacyServiceLive = AtifPrivacyService.layerLive.pipe(
    Layer.provide(Layer.mergeAll(CoreStoresWithGitHub, NostrIdentityServiceLive))
  )
  const SecretProviderRegistryLive = SecretProviderRegistryLiveFromEnv()
  const RemoteRuntimeAdapterLive = RemoteRuntimeAdapter.layerLive.pipe(
    Layer.provide(
      Layer.mergeAll(CoreStoresWithGitHub, AgentRuntimeStoreLive, SecretProviderRegistryLive)
    )
  )

  const CoreControlPlane = SessionHub.layer.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        CoreStoresWithGitHub,
        AgentRuntimeStoreLive,
        WorkspaceService.layerFromEnv
      )
    )
  )

  const OpenAgentsCloudRouterLive = OpenAgentsCloudRouter.layerFromEnv.pipe(
    Layer.provideMerge(CoreControlPlane)
  )
  const WorkspaceBrowserCdpRunnerLive = WorkspaceBrowserCdpRunner.layerFromEnv

  const ControlPlaneServices = Layer.mergeAll(
    CoreControlPlane,
    OpenAgentsCloudRouterLive,
    WorkspaceBrowserCdpRunnerLive,
    SourceControlRegistryLive.pipe(Layer.provideMerge(CoreStoresWithGitHub)),
    WorkspaceService.layerFromEnv,
    ManagedPolicyLive,
    BrowserSessionVaultLive,
    AcpRegistryLive,
    AgentRuntimeStoreLive,
    HybridOffloadRouterLive,
    NostrIdentityServiceLive,
    AtifPrivacyServiceLive,
    RemoteRuntimeAdapterLive,
    GitPushHookGuard.layer,
    SecretProviderRegistryLive,
    PublicProjectService.layerLive.pipe(Layer.provideMerge(BaseStores)),
    MeshServiceLive,
    PluginClearingService.layerFromEnv.pipe(Layer.provide(BaseStores)),
    EarnBugReportService.layerFromEnv.pipe(Layer.provide(BaseStores)),
    ManagedToolGatewayService.layerFromEnv.pipe(
      Layer.provide(Layer.mergeAll(BaseStores, WorkspaceBrowserCdpRunnerLive))
    ),
    CloudAgentService.layerFromEnv.pipe(Layer.provide(BaseStores)),
    StatusTelemetryServiceLive.pipe(
      Layer.provideMerge(Layer.mergeAll(BaseStores, MeshServiceLive))
    ),
    PrereleaseGateConfig.layer({
      prereleaseDefault: overrides.prereleaseDefault,
      apiConsoleDefault: overrides.apiConsoleDefault,
      simpleDec14LaunchDefault: overrides.simpleDec14LaunchDefault
    })
  ).pipe(
    Layer.provideMerge(
      PreviewService.layerFromEnv.pipe(
        Layer.provide(Layer.mergeAll(CoreControlPlane, WorkspaceService.layerFromEnv))
      )
    )
  )

  const WorkspaceQueriesServer = Layer.mergeAll(
    AuthStatusQuery.toLayer(
      Effect.gen(function*() {
        const auth = yield* Auth
        const workos = yield* WorkOSService
        const surface = resolvePrereleaseSurfaceState({
          principal: null,
          prereleaseDefault: overrides.prereleaseDefault,
          apiConsoleDefault: overrides.apiConsoleDefault,
          simpleDec14LaunchDefault: overrides.simpleDec14LaunchDefault
        })
        return () =>
          Effect.succeed({
            checked: false,
            authenticated: true,
            signedIn: false,
            isAdmin: false,
            authRequired: auth.mode === "required",
            workosEnabled: workos.enabled,
            apiConsoleOnly: surface.apiConsoleOnly,
            apiConsoleLaunch: surface.apiConsoleLaunch,
            simpleDec14Launch: surface.simpleDec14Launch,
            launchStarterClaimed: false,
            thirdPartyLinked: false,
            needsThirdPartyLink: false,
            label: "",
            email: null,
            githubConnected: false,
            githubNeedsReauth: false,
            githubLogin: null,
            githubScopes: []
          })
      })
    ),
    HealthQuery.toLayer(
      Effect.gen(function*() {
        const hub = yield* SessionHub
        return () =>
          hub.health().pipe(
            Effect.map((h) => ({
              ok: h.ok,
              controlPlaneOk: h.controlPlaneOk,
              storageMode: h.storageMode,
              backendMode: h.backendMode,
              workerLabel: h.worker.label,
              activeSessions: h.activeSessions,
              cachedRepos: [...h.cachedRepos]
            }))
          )
      })
    ),
    EnvironmentsQuery.toLayer(
      Effect.gen(function*() {
        const auth = yield* Auth
        const envStore = yield* EnvironmentStore
        const hub = yield* SessionHub
        return () => {
          if (auth.mode === "required") {
            return Effect.succeed({ environments: [], cachedRepos: [] })
          }
          return Effect.all([
            auth.resolveHeaders({}, "GET").pipe(
              Effect.flatMap((principal) => envStore.list(principal.accountId)),
              Effect.catch(() => Effect.succeed([]))
            ),
            hub.health().pipe(
              Effect.map((h) => h.cachedRepos),
              Effect.catch(() => Effect.succeed([]))
            )
          ]).pipe(
            Effect.map(([environments, cachedRepos]) => ({
              environments: [...environments],
              cachedRepos: [...cachedRepos]
            }))
          )
        }
      })
    ),
    ConversationsQuery.toLayer(
      Effect.gen(function*() {
        const auth = yield* Auth
        const store = yield* SessionEventStore
        return () => {
          if (auth.mode === "required") {
            return Effect.succeed({ conversations: [] })
          }
          return auth.resolveHeaders({}, "GET").pipe(
            Effect.flatMap((principal) => store.listConversations(principal.accountId)),
            Effect.map((conversations) => ({ conversations: [...conversations] })),
            Effect.catch(() => Effect.succeed({ conversations: [] }))
          )
        }
      })
    ),
    ConversationsStreamQuery.toLayer(
      Effect.gen(function*() {
        const auth = yield* Auth
        const store = yield* SessionEventStore
        return ({ teamId, projectId }) => {
          if (auth.mode === "required") {
            return Stream.succeed({ conversations: [] })
          }
          return Stream.fromEffect(
            auth.resolveHeaders({}, "GET").pipe(
              Effect.flatMap((principal) =>
                store.listConversations(principal.accountId, {
                  ...(teamId ? { teamId } : {}),
                  ...(projectId ? { projectId } : {})
                })
              ),
              Effect.map((conversations) => ({ conversations: [...conversations] })),
              Effect.catch(() => Effect.succeed({ conversations: [] }))
            )
          )
        }
      })
    ),
    DesktopHostsQuery.layerSsr,
    TeamsQuery.layerSsr,
    TeamDetailsQuery.layerSsr,
    AccountBalancesQuery.layerSsr,
    UsageSummaryQuery.layerSsr,
    NetworkUsageQuery.layerSsr,
    IntrospectQuery.layerSsr,
    WorkspaceTreeQuery.layerSsr,
    WorkspaceFileQuery.layerSsr,
    WorkspaceDiffQuery.layerSsr,
    DesktopQueriesWeb,
    DiagnosticsQueriesSsr,
    ProviderAccountQueriesSsr,
    RuntimeQueriesSsr,
    BrowserSessionQueriesSsr,
    PublicGraphQuery.toLayer(
      Effect.gen(function*() {
        const publicProjects = yield* PublicProjectService
        return ({ teamSlug, focusProjectSlug }) =>
          publicProjects.getGraph({ teamSlug, focusProjectSlug }).pipe(
            Effect.mapError((err) => ({
              _tag: "PublicProjectQueryError" as const,
              status: err.status,
              message: err.message
            }))
          )
      })
    ),
    PublicTeamQuery.toLayer(
      Effect.gen(function*() {
        const publicProjects = yield* PublicProjectService
        return ({ teamSlug }) =>
          publicProjects.getTeam(teamSlug).pipe(
            Effect.mapError((err) => ({
              _tag: "PublicProjectQueryError" as const,
              status: err.status,
              message: err.message
            })),
            Effect.flatMap((detail) =>
              detail !== null
                ? Effect.succeed(detail)
                : Effect.fail({
                    _tag: "PublicProjectQueryError" as const,
                    status: 404,
                    message: "Public team not found."
                  })
            )
          )
      })
    ),
    PublicProjectQuery.toLayer(
      Effect.gen(function*() {
        const publicProjects = yield* PublicProjectService
        return ({ teamSlug, projectSlug }) =>
          publicProjects.getProject(teamSlug, projectSlug).pipe(
            Effect.mapError((err) => ({
              _tag: "PublicProjectQueryError" as const,
              status: err.status,
              message: err.message
            })),
            Effect.flatMap((detail) =>
              detail !== null
                ? Effect.succeed(detail)
                : Effect.fail({
                    _tag: "PublicProjectQueryError" as const,
                    status: 404,
                    message: "Public project not found."
                  })
            )
          )
      })
    ),
    PlatformCapabilitiesQuery.layerSsr
  )

  const HomeSsrRoute = HttpRouter.use((router) =>
    Effect.gen(function*() {
      const auth = yield* Auth
      const workos = yield* WorkOSService
      const syncTokensOpt = yield* Effect.serviceOption(SyncTokenService)
      const githubStoreOpt = yield* Effect.serviceOption(GitHubConnectionStore)
      const baseServices = Context.omit(Scope.Scope)(yield* Effect.context<any>())
      const renderHome = HtmlServer.renderToHtml(App, Router.props(AppRoute))

      const renderAuthedSsrRequest = (request: HttpServerRequest.HttpServerRequest) =>
        Effect.gen(function*() {
          const resolvedPrincipal = yield* auth.resolveHeaders(request.headers, "GET").pipe(
            Effect.map((principal) => {
              if (
                principal.authMethod !== "dev_local" &&
                syncTokensOpt._tag === "Some" &&
                syncTokensOpt.value.isSessionRevoked(resolvePrincipalSessionId(principal))
              ) {
                return null
              }
              return principal
            }),
            Effect.orElseSucceed(() => null)
          )
          const isSignedIn =
            resolvedPrincipal !== null && resolvedPrincipal.authMethod !== "dev_local"
          const githubConn =
            resolvedPrincipal !== null && githubStoreOpt._tag === "Some"
              ? yield* githubStoreOpt.value
                  .get(resolvedPrincipal.accountId)
                  .pipe(Effect.orElseSucceed(() => null))
              : null
          const workosGithubStatus =
            githubConn === null &&
            workos.enabled &&
            resolvedPrincipal !== null &&
            resolvedPrincipal.workosUserId
              ? yield* workos
                  .getGitHubStatus({
                    userId: resolvedPrincipal.workosUserId,
                    organizationId: resolvedPrincipal.organizationId
                  })
                  .pipe(Effect.orElseSucceed(() => null))
              : null

          const surface = resolvePrereleaseSurfaceState({
            principal: resolvedPrincipal,
            prereleaseDefault: overrides.prereleaseDefault,
            apiConsoleDefault: overrides.apiConsoleDefault,
            simpleDec14LaunchDefault: overrides.simpleDec14LaunchDefault
          })
          const ssrGithubConnected =
            githubConn !== null || workosGithubStatus?.connected === true
          const creditLedgerOpt = yield* Effect.serviceOption(CreditLedgerService)
          const ssrCreditBalance =
            isSignedIn && creditLedgerOpt._tag === "Some"
              ? (yield* creditLedgerOpt.value
                  .getAccountSummary(resolvedPrincipal.accountId)
                  .pipe(Effect.orElseSucceed(() => null)))?.balanceUsdMicros ?? 0
              : 0
          const ssrLaunchGate =
            isSignedIn && creditLedgerOpt._tag === "Some"
              ? yield* resolveLaunchV1CreditGateState({
                  principal: resolvedPrincipal,
                  githubConnected: ssrGithubConnected,
                  balanceUsdMicros: ssrCreditBalance,
                  creditLedger: creditLedgerOpt.value
                })
              : {
                  launchStarterClaimed: false,
                  thirdPartyLinked: false,
                  needsThirdPartyLink: false,
                  linkedProvider: null
                }
          const authStatusForRequest = {
            checked: true,
            authenticated: isSignedIn,
            signedIn: isSignedIn,
            isAdmin: isSignedIn ? isAdminEmail(resolvedPrincipal.email ?? null) : false,
            authRequired: auth.mode === "required",
            workosEnabled: workos.enabled,
            apiConsoleOnly: surface.apiConsoleOnly,
            apiConsoleLaunch: surface.apiConsoleLaunch,
            simpleDec14Launch: surface.simpleDec14Launch,
            launchStarterClaimed: ssrLaunchGate.launchStarterClaimed,
            thirdPartyLinked: ssrLaunchGate.thirdPartyLinked,
            needsThirdPartyLink: ssrLaunchGate.needsThirdPartyLink,
            ...(isSignedIn ? { accountId: resolvedPrincipal.accountId } : {}),
            label: isSignedIn ? resolvedPrincipal.label : "",
            email: isSignedIn ? (resolvedPrincipal.email ?? null) : null,
            githubConnected: ssrGithubConnected,
            githubNeedsReauth: workosGithubStatus?.needsReauth === true,
            githubLogin: githubConn?.login ?? workosGithubStatus?.login ?? null,
            githubScopes: [...(githubConn?.scopes ?? workosGithubStatus?.scopes ?? [])]
          }

          const rendered = yield* renderHome.pipe(
            Effect.provide(Router.static({ routes: AppRoute, url: request.url })),
            Effect.provide(AuthStatusQuery.toLayer(() => Effect.succeed(authStatusForRequest))),
            Effect.provideContext(baseServices)
          )

          return HttpServerResponse.text(document(rendered), {
            status: 200,
            contentType: "text/html",
            headers:
              isSignedIn || surface.simpleDec14Launch
                ? { "cache-control": "no-store", vary: "Cookie" }
                : { vary: "Cookie" }
          })
        })

      yield* router.add("GET", "/", renderAuthedSsrRequest)
      yield* router.add("GET", "/chat", renderAuthedSsrRequest)
      yield* router.add("GET", "/chat/:id", renderAuthedSsrRequest)

      const sharedSessionStore = yield* SharedSessionStore
      const escapeHtmlAttr = (raw: string): string =>
        raw
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")
          .replaceAll('"', "&quot;")
          .replaceAll("'", "&#39;")

      yield* router.add("GET", "/s/:shareId", (request) =>
        Effect.gen(function* () {
          const params = yield* HttpRouter.params
          const shareId = (params["shareId"] ?? "").trim()
          const meta = yield* sharedSessionStore
            .getShareMeta(shareId)
            .pipe(Effect.orElseSucceed(() => null))

          const rendered = yield* renderHome.pipe(
            Effect.provide(Router.static({ routes: AppRoute, url: request.url })),
            Effect.provideContext(baseServices)
          )
          const rawHtml = document(rendered)

          if (!meta) {
            const notFoundHead = `<meta name="robots" content="noindex, nofollow"/><title>Not found — OpenAgents</title>`
            const notFoundHtml = rawHtml.includes("</head>")
              ? rawHtml.replace("</head>", `${notFoundHead}</head>`)
              : rawHtml
            return HttpServerResponse.text(notFoundHtml, {
              status: 404,
              contentType: "text/html; charset=utf-8",
              headers: {
                "cache-control": "no-store",
                "x-robots-tag": "noindex, nofollow"
              }
            })
          }

          const metaTags =
            meta.visibility === "public" && meta.publicMeta
              ? `<meta name="robots" content="noindex, nofollow"/><meta property="og:title" content="${escapeHtmlAttr(meta.publicMeta.title)}"/><meta property="og:description" content="${escapeHtmlAttr(`${meta.publicMeta.turnCount} ${meta.publicMeta.turnCount === 1 ? "turn" : "turns"} — OpenAgents`)}"/><title>${escapeHtmlAttr(meta.publicMeta.title)} — OpenAgents</title>`
              : `<meta name="robots" content="noindex, nofollow"/><title>Shared session — OpenAgents</title>`
          const enrichedHtml = rawHtml.includes("</head>")
            ? rawHtml.replace("</head>", `${metaTags}</head>`)
            : rawHtml

          return HttpServerResponse.text(enrichedHtml, {
            status: 200,
            contentType: "text/html; charset=utf-8",
            headers: {
              "cache-control": "no-store",
              "x-robots-tag": "noindex, nofollow"
            }
          })
        })
      )
    })
  ).pipe(Layer.provide([SessionStream.layerSsr, WorkspaceQueriesServer, SessionCommandsNoop]))

  return bindServerLayerEffuseRuntime(
    Layer.mergeAll(
      DevSeedFixtureLayer,
      AgentReadyRoutes,
      makeChatAuthGuard({
        prereleaseDefault: overrides.prereleaseDefault,
        apiConsoleDefault: overrides.apiConsoleDefault,
        simpleDec14LaunchDefault: overrides.simpleDec14LaunchDefault
      }),
      HomeSsrRoute,
      ApiRoutes,
      AuthWorkosRoutes,
      GithubAuthRoutes,
      ConversationSyncRoutes,
      EffuseSyncRpcRoutes,
      SessionControlRoutes,
      CloudMirrorRoutes,
      ShareRoutes,
      TeamsRoutes,
      ProjectsRoutes,
      PublicProjectRoutes,
      DesktopHostRoutes,
      MemoryChatInternalRoutes,
      TraceRoutes,
      DataBrokerRoutes,
      ExplorerRoutes,
      PluginClearingRoutes,
      StripeCreditsRoutes,
      VoiceClusterRoutes,
      EmbeddingsRoutes,
      ImageGenerationRoutes,
      GatewayV1Routes,
      SyncPromoteRoutes,
      ComposerRoutes,
      HandoffRoutes,
      OpenAgentsHandoffRoutes,
      ThreadHygieneRoutes,
      ProviderAccountRoutes,
      RuntimeRoutes,
      RemoteRuntimeRoutes,
      BrowserSessionRoutes,
      NostrIdentityRoutes,
      WorkspaceProxyRoutes,
      WorkbenchRoutes,
      ProviderExecutionRoutes,
      SecretRoutes,
      DiagnosticsRoutes,
      EncryptionRoutes,
      MeshRoutes,
      StatusRoutes,
      DeclaudeRoutes,
      EffuseTpsRoutes,
      AgentDeviceAuthRoutes,
      AgentSelfRegistrationRoutes,
      WebReaderRoutes,
      InferenceRoutes,
      UpdateRoutes,
      McpHttpRoutes,
      McpGatewayRoutes,
      layerHttp(App, {
        routes: AppRoute,
        document
      }).pipe(Layer.provide([SessionStream.layerSsr, WorkspaceQueriesServer, SessionCommandsNoop]))
    ).pipe(Layer.provide([ControlPlaneServices, HttpServer.layerServices])),
    effuseSyncRuntime
  )
}
