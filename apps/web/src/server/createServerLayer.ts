/// <reference types="effect/ui/html/HtmlServerViteDocument" />
import { HtmlServer } from "effect/ui/html"
import { layerHttp } from "effect/ui/html/HtmlServerHttp"
import { Router } from "effect/ui"
import { Context, Effect, Layer, Scope, Stream } from "effect"
import { HttpRouter, HttpServer, type HttpServerRequest, HttpServerResponse } from "effect/http"
import { isAdminEmail } from "@openagentsinc/shared/admin.ts"
import { document } from "virtual:effect/ui/document"
import { App } from "../client/App.ts"
import { SessionCommandsNoop } from "../client/commands/SessionCommands.ts"
import { TeamDocsQueriesSsr } from "../client/queries/TeamDocsQueries.ts"
import { BrowserSessionQueriesSsr } from "../client/queries/BrowserSessionQueries.ts"
import { ConsumerAppsQueriesSsr } from "../client/queries/ConsumerAppQueries.ts"
import { DesktopQueriesWeb } from "../client/queries/DesktopQueries.ts"
import { DiagnosticsQueriesSsr } from "../client/queries/DiagnosticsQueries.ts"
import { MobilePushQueriesSsr } from "../client/queries/MobilePushQueries.ts"
import {
  PublicGraphQuery,
  PublicProjectQuery,
  PublicTeamQuery
} from "../client/queries/PublicProjectQueries.ts"
import { ProviderAccountQueriesSsr } from "../client/queries/ProviderAccountQueries.ts"
import { RuntimeQueriesSsr } from "../client/queries/RuntimeQueries.ts"
import { SessionStream } from "../client/queries/SessionStream.ts"
import { SourceControlQueriesSsr } from "../client/queries/SourceControlQueries.ts"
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
  ProjectMcpStateQuery,
  ProjectWorkflowsQuery,
  ProjectWorkspaceQuery,
  ProjectsQuery,
  TeamDetailsQuery,
  TeamsQuery,
  UsageSummaryQuery
} from "../client/queries/WorkspaceQueries.ts"
import { WorkspaceDiffQuery, WorkspaceFileQuery, WorkspaceTreeQuery } from "../client/queries/WorkspaceFileQueries.ts"
import { PlatformCapabilitiesQuery } from "../client/services/PlatformCapabilities.ts"
import { ActionCatalogBridgeLive } from "../mcp/ActionCatalogBridgeLive.ts"
import { McpGatewayRoutes, McpGatewayServicesLive } from "../mcp/GatewayRoutes.ts"
import { McpHttpRoutes } from "../mcp/HttpRoutes.ts"
import { AppRoute } from "@openagentsinc/shared/routes.ts"
import { ApiHttpClientFetchLayer } from "@openagentsinc/shared/effect-http-client.ts"
import { AcpRegistryService } from "./AcpRegistryService.ts"
import { ActionInvokeService } from "./ActionInvokeService.ts"
import { RsiAutonomousShiftRunner } from "./RsiAutonomousShiftRunner.ts"
import { RsiBenchmarkSynthesizer } from "./RsiBenchmarkSynthesizer.ts"
import { RsiConvexControlStore } from "./RsiConvexControlStore.ts"
import { RsiLlmPrincipalEngine } from "./RsiLlmPrincipalEngine.ts"
import { RsiLoopService } from "./RsiLoopService.ts"
import { RsiSlashCommandDispatcher } from "./rsiSlashCommandDispatcher.ts"
import { AgentDeviceAuthService } from "./AgentDeviceAuthService.ts"
import { AgentSelfRegistrationService } from "./AgentSelfRegistrationService.ts"
import { AgentReadyRoutes } from "./AgentReadyRoutes.ts"
import { AgentRuntimeStore } from "./AgentRuntimeStore.ts"
import { ApiRoutes } from "./apiRoutes.ts"
import { AtifPrivacyService } from "./AtifPrivacyService.ts"
import { Auth, resolvePrincipalSessionId } from "./Auth.ts"
import { AutonomousOrchestrator } from "./AutonomousOrchestrator.ts"
import { AutonomousSubstrateService } from "./AutonomousSubstrateService.ts"
import { BehavioralSurgeryMarketplaceService } from "./BehavioralSurgeryMarketplaceService.ts"
import { BriefingService } from "./BriefingService.ts"
import { BrowserSessionVault } from "./BrowserSessionVault.ts"
import { CapabilityGrantService } from "./CapabilityGrantService.ts"
import { makeChatAuthGuard } from "./chatAuthGuard.ts"
import { PrereleaseGateConfig, resolvePrereleaseSurfaceState } from "./prereleaseGate.ts"
import { resolveLaunchV1CreditGateState } from "./launchStarterCredits.ts"
import { ChatControlToolService } from "./ChatControlToolService.ts"
import { CompanyAlignmentLoraService } from "./CompanyAlignmentLoraService.ts"
import { ConsumerOAuthService } from "./ConsumerOAuthService.ts"
import { ScopedConnectorService } from "./connectors/ScopedConnectorService.ts"
import { OpenApiConnectorRegistry } from "./connectors/openapi/OpenApiConnectorRegistry.ts"
import { ConversationImportUploadStore } from "./ConversationImportUploadStore.ts"
import { CreditLedgerService } from "./CreditLedgerService.ts"
import { EncryptionKeyService } from "./crypto/EncryptionKeyService.ts"
import { DesktopHostHub } from "./DesktopHostHub.ts"
import { GatewayV1Service } from "./GatewayV1Service.ts"
import { DocumentText } from "./DocumentText.ts"
import { DogfoodSystemsService } from "./DogfoodSystemsService.ts"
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
  SandboxProvisionerService,
  SarahHostedBroker
} from "./hosted/HostedSeams.ts"
import { HybridOffloadRouter } from "./HybridOffloadRouter.ts"
import { AttentionRoutingService } from "./AttentionRoutingService.ts"
import { ImplicitFeedbackHarvesterService } from "./ImplicitFeedbackHarvester.ts"
import { InteractionService } from "./InteractionService.ts"
import { OpenAgentsCloudRouter } from "./OpenAgentsCloudRouter.ts"
import { PlatformV1CoreService } from "./PlatformV1CoreService.ts"
import { PlatformV1ManagedService } from "./PlatformV1ManagedService.ts"
import { ProContextService } from "./ProContextService.ts"
import { ProGovernanceService } from "./ProGovernanceService.ts"
import { ProWorkAndSurfaceService } from "./ProWorkAndSurfaceService.ts"
import { SlackAgentService } from "./slack/SlackAgentService.ts"
import {
  IssueThreadLinkStore,
  IssueTrackerRegistry,
  makeGitHubIssueTracker,
  makeGitLabIssueTracker,
  makeJiraIssueTracker,
  makeLinearIssueTracker
} from "./issueTrackers/index.ts"
import { ManagedPolicy } from "./ManagedPolicy.ts"
import { MemoryLedgerStore } from "./MemoryLedgerStore.ts"
import { MeshService } from "./MeshService.ts"
import { MobilePushService } from "./MobilePushService.ts"
import { NostrIdentityService } from "./NostrIdentityService.ts"
import { OperatorInboxService } from "./OperatorInboxService.ts"
import { OperatorRoleService } from "./OperatorRoleService.ts"
import { PreviewService } from "./PreviewService.ts"
import { PromiseLedgerService } from "./PromiseLedgerService.ts"
import { ProjectCoordinator } from "./ProjectCoordinator.ts"
import { ProjectWorkspaceStore } from "./ProjectWorkspaceStore.ts"
import { PublicProjectService } from "./PublicProjectService.ts"
import { ProviderAccountService } from "./ProviderAccountService.ts"
import { AuthRateLimitStore } from "./RateLimitService.ts"
import { ActionInvokeRoutes } from "./routes/actionInvokeRoutes.ts"
import { AgentDeviceAuthRoutes } from "./routes/agentDeviceAuthRoutes.ts"
import { AgentSelfRegistrationRoutes } from "./routes/agentSelfRegistrationRoutes.ts"
import { AutonomousSubstrateRoutes } from "./routes/autonomousSubstrateRoutes.ts"
import { AuthWorkosRoutes } from "./routes/authWorkosRoutes.ts"
import { BriefingRoutes } from "./routes/briefingRoutes.ts"
import { BrowserSessionRoutes } from "./routes/browserSessionRoutes.ts"
import { CapabilityRoutes } from "./routes/capabilityRoutes.ts"
import { CompanyAlignmentLoraRoutes } from "./routes/companyAlignmentLoraRoutes.ts"
import { ComposerRoutes } from "./routes/composerRoutes.ts"
import { ConsumerOAuthRoutes } from "./routes/consumerOAuthRoutes.ts"
import { ScopedConnectorsRoutes } from "./routes/scopedConnectorsRoutes.ts"
import { OpenApiConnectorRoutes } from "./routes/openApiConnectorRoutes.ts"
import { ConversationSyncRoutes } from "./routes/conversationSyncRoutes.ts"
import { DesktopHostRoutes } from "./routes/desktopHostRoutes.ts"
import { DiagnosticsRoutes } from "./routes/diagnosticsRoutes.ts"
import { EncryptionRoutes } from "./routes/encryptionRoutes.ts"
import { SwarmXpRoutes } from "./routes/swarmXpRoutes.ts"
import { SwarmXpRewardsService } from "./SwarmXpRewardsService.ts"
import { GithubAuthRoutes } from "./routes/githubAuthRoutes.ts"
import { HandoffRoutes } from "./routes/handoffRoutes.ts"
import { OpenAgentsHandoffRoutes } from "./routes/openagentsHandoffRoutes.ts"
import { InferenceRoutes } from "./routes/inferenceRoutes.ts"
import { InteractionsRoutes } from "./routes/interactionsRoutes.ts"
import { PlatformV1CoreRoutes } from "./routes/platformV1CoreRoutes.ts"
import { PlatformV1ManagedRoutes } from "./routes/platformV1ManagedRoutes.ts"
import { ProContextRoutes } from "./routes/proContextRoutes.ts"
import { ProGovernanceRoutes } from "./routes/proGovernanceRoutes.ts"
import { ProWorkAndSurfaceRoutes } from "./routes/proWorkAndSurfaceRoutes.ts"
import { SlackAgentRoutes } from "./routes/slackAgentRoutes.ts"
import { SlackAgentWavesRoutes } from "./routes/slackAgentWavesRoutes.ts"
import { MemoryChatInternalRoutes } from "./routes/memoryChatInternalRoutes.ts"
import { MeshRoutes } from "./routes/meshRoutes.ts"
import { StatusRoutes } from "./routes/statusRoutes.ts"
import { StatusTelemetryServiceLive } from "./StatusTelemetryService.ts"
import { MobilePushRoutes } from "./routes/mobilePushRoutes.ts"
import { StripeCreditsRoutes } from "./routes/stripeCreditsRoutes.ts"
import { ProAudioRoutes } from "./routes/proAudioRoutes.ts"
import { VoiceClusterRoutes } from "./routes/voiceClusterRoutes.ts"
import { EmbeddingsRoutes } from "./routes/embeddingsRoutes.ts"
import { GatewayV1Routes } from "./routes/gatewayV1Routes.ts"
import { SyncPromoteRoutes } from "./routes/syncPromoteRoutes.ts"
import { NostrIdentityRoutes } from "./routes/nostrIdentityRoutes.ts"
import { OperatorInboxRoutes } from "./routes/operatorInboxRoutes.ts"
import { OperatorRolesRoutes } from "./routes/operatorRolesRoutes.ts"
import { ProjectAutomationRoutes } from "./routes/projectAutomationRoutes.ts"
import { ProjectsRoutes } from "./routes/projectsRoutes.ts"
import { ProviderAccountRoutes } from "./routes/providerAccountRoutes.ts"
import { ProviderExecutionRoutes } from "./routes/providerExecutionRoutes.ts"
import { PublicProjectRoutes } from "./routes/publicProjectRoutes.ts"
import { SarahEp289Routes } from "./routes/sarahEp289Routes.ts"
import { SarahPrivateRoutes } from "./routes/sarahPrivateRoutes.ts"
import { SarahRoutes } from "./routes/sarahRoutes.ts"
import { SarahEp289Service } from "./SarahEp289Service.ts"
import { SarahFunnelService } from "./SarahFunnelService.ts"
import { RemoteRuntimeRoutes } from "./routes/remoteRuntimeRoutes.ts"
import { RuntimeRoutes } from "./routes/runtimeRoutes.ts"
import { SecretRoutes } from "./routes/secretRoutes.ts"
import { SessionControlRoutes } from "./routes/sessionControlRoutes.ts"
import { SourceControlRoutes } from "./routes/sourceControlRoutes.ts"
import { TeamDocsRoutes } from "./routes/teamDocsRoutes.ts"
import { TeamsRoutes } from "./routes/teamsRoutes.ts"
import { ThreadHygieneRoutes } from "./routes/threadHygieneRoutes.ts"
import { TraceRoutes } from "./routes/traceRoutes.ts"
import { UpdateRoutes } from "./routes/updateRoutes.ts"
import { WebReaderRoutes } from "./routes/webReaderRoutes.ts"
import { WorkbenchRoutes } from "./routes/workbenchRoutes.ts"
import { WorkflowRoutes } from "./routes/workflowRoutes.ts"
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
  PullRequestReviewGuideService,
  SourceControlRegistry
} from "./sourceControl/index.ts"
import { SyncTokenService } from "./SyncTokenService.ts"
import { SubstrateSchedulerDaemon } from "./SubstrateSchedulerDaemon.ts"
import { TeamEmailService } from "./TeamEmailService.ts"
import { TeamDocStore } from "./TeamDocStore.ts"
import { TeamProjectStore } from "./TeamProjectStore.ts"
import { TestTimeCapabilityService } from "./TestTimeCapabilityService.ts"
import { DevSeedFixtureLayer } from "./devSeedFixtureHelpers.ts"
import { TraceArchiveStore } from "./TraceArchiveStore.ts"
import { UrlReaderService } from "./UrlReaderService.ts"
import { WorkflowService } from "./workflows/WorkflowService.ts"
import { WorkflowPersistence } from "./workflows/WorkflowStore.ts"
import { WorkOSService } from "./WorkOSContract.ts"
import { WorkloadGovernanceService } from "./WorkloadGovernanceService.ts"
import { WorkspaceArchAndSkillsService } from "./WorkspaceArchAndSkillsService.ts"
import { WorkspaceBrowserService } from "./WorkspaceBrowserService.ts"
import { WorkspaceBrowserCdpRunner } from "./WorkspaceBrowserCdpRunner.ts"
import { WorkspaceDatabaseService } from "./WorkspaceDatabaseService.ts"
import { WorkspaceFunctionService } from "./WorkspaceFunctionService.ts"
import { WorkspaceKnowledgeAndTelemetryService } from "./WorkspaceKnowledgeAndTelemetryService.ts"
import { WorkspaceMachineService } from "./WorkspaceMachineService.ts"
import { WorkspaceMcpConnectionService } from "./WorkspaceMcpConnectionService.ts"
import { WorkspaceSessionService } from "./WorkspaceSessionService.ts"
import { WorkspaceWebsiteService } from "./WorkspaceWebsiteService.ts"
import { WorkspaceService } from "./WorkspaceService.ts"

export interface OpenAgentsServerOverrides {
  readonly workosLayer?: Layer.Layer<WorkOSService> | undefined
  readonly teamEmailLayer?: Layer.Layer<TeamEmailService> | undefined
  readonly authProviderLayer?: Layer.Layer<AuthProviderService> | undefined
  readonly sandboxProvisionerLayer?: Layer.Layer<SandboxProvisionerService> | undefined
  readonly quotaPolicyLayer?: Layer.Layer<HostedQuotaAndAbusePolicy> | undefined
  readonly catalogOverlayLayer?: Layer.Layer<HostedCatalogOverlay> | undefined
  readonly sarahBrokerLayer?: Layer.Layer<SarahHostedBroker> | undefined
  readonly prereleaseDefault?: boolean | undefined
  readonly apiConsoleDefault?: boolean | undefined
  readonly simpleDec14LaunchDefault?: boolean | undefined
}

/**
 * Pure, dependency-free control-plane + SSR layer factory.
 *
 * Defaults to 100% open self-hosted services (`WorkOSService.layerDisabled`,
 * `AuthProviderService.layerOpenSelfHost`, `SandboxProvisionerService.layerOpenSelfHost`,
 * `HostedQuotaAndAbusePolicy.layerSelfHost`, `HostedCatalogOverlay.layerSelfHost`).
 *
 * Hosted deployments (such as `openagents.com`) pass their private hosted layers
 * via `overrides` at `entry.server.ts`.
 */
export const createOpenAgentsServerLayer = (overrides: OpenAgentsServerOverrides = {}) => {
  const workosLayer = overrides.workosLayer ?? WorkOSService.layerFromEnv
  const teamEmailLayer = overrides.teamEmailLayer ?? TeamEmailService.layerFromEnv
  const authProviderLayer =
    overrides.authProviderLayer ?? AuthProviderService.layerFromWorkOS.pipe(Layer.provide(workosLayer))
  const sandboxProvisionerLayer =
    overrides.sandboxProvisionerLayer ?? SandboxProvisionerService.layerOpenSelfHost
  const quotaPolicyLayer = overrides.quotaPolicyLayer ?? HostedQuotaAndAbusePolicy.layerSelfHost
  const catalogOverlayLayer = overrides.catalogOverlayLayer ?? HostedCatalogOverlay.layerSelfHost
  const sarahBrokerLayer = overrides.sarahBrokerLayer ?? SarahHostedBroker.layerSelfHost

  const CreditLedgerServiceLive = CreditLedgerService.layerFromEnv
  const GitHubConnectionStoreLive = GitHubConnectionStore.layerFromEnv
  const EncryptionKeyServiceLive = EncryptionKeyService.layerFromEnv
  const SyncTokenServiceLive = SyncTokenService.layerFromEnv
  const DesktopHostHubLive = DesktopHostHub.layerFromEnv.pipe(
    Layer.provideMerge(SyncTokenServiceLive)
  )
  const ActionInvokeServiceLive = ActionInvokeService.layerFromEnv
  const BehavioralSurgeryMarketplaceServiceLive =
    BehavioralSurgeryMarketplaceService.layerFromEnv.pipe(
      Layer.provideMerge(ActionInvokeServiceLive)
    )
  const SwarmXpRewardsServiceLive = SwarmXpRewardsService.layerFromEnv.pipe(
    Layer.provideMerge(CreditLedgerServiceLive)
  )
  const GatewayV1ServiceLive = GatewayV1Service.layer.pipe(
    Layer.provide(CreditLedgerServiceLive)
  )
  const MeshServiceLive = MeshService.layerFromEnv.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        CreditLedgerServiceLive,
        SwarmXpRewardsServiceLive,
        DesktopHostHubLive,
        BehavioralSurgeryMarketplaceServiceLive
      )
    )
  )
  const AuthLive = Layer.effect(
    Auth,
    Effect.gen(function*() {
      const mesh = yield* MeshService
      return Auth.make({
        ...Auth.resolveConfigFromEnv(),
        meshApiKeyVerifier: mesh.asApiKeyVerifier()
      })
    })
  ).pipe(Layer.provide(MeshServiceLive))

  const BaseStores = Layer.mergeAll(
    AuthLive,
    MeshServiceLive,
    DocumentText.layer,
    GatewayV1ServiceLive,
    UrlReaderService.layerFromEnv.pipe(Layer.provide(DocumentText.layer)),
    GoalVerifier.layerFromEnv,
    EnvironmentStore.layerFromEnv,
    GitHubConnectionStoreLive,
    CreditLedgerServiceLive,
    AuthRateLimitStore.layerFromEnv,
    GitHubWebhookStateStore.layerFromEnv,
    MobilePushService.layerFromEnv,
    ProviderAccountService.layerFromEnv,
    Layer.mergeAll(
      SessionEventStore.layerFromEnv,
      SessionUploadStore.layerFromEnv.pipe(Layer.provide(DocumentText.layer)),
      MemoryLedgerStore.layerFromEnv,
      TraceArchiveStore.layerFromEnv,
      ConversationImportUploadStore.layerFromEnv
    ).pipe(Layer.provideMerge(EncryptionKeyServiceLive)),
    workosLayer,
    teamEmailLayer,
    authProviderLayer,
    sandboxProvisionerLayer,
    quotaPolicyLayer,
    catalogOverlayLayer,
    sarahBrokerLayer,
    WorkerBackend.layerFromEnv,
    DesktopHostHubLive,
    Layer.mergeAll(ProjectWorkspaceStore.layerFromEnv, TeamDocStore.layerFromEnv).pipe(
      Layer.provideMerge(Layer.mergeAll(TeamProjectStore.layerFromEnv, EncryptionKeyServiceLive))
    ),
    AgentDeviceAuthService.layerFromEnv.pipe(
      Layer.provide(
        Layer.mergeAll(
          AuthLive,
          SyncTokenServiceLive,
          TeamProjectStore.layerFromEnv,
          EncryptionKeyServiceLive
        )
      )
    ),
    AgentSelfRegistrationService.layerFromEnv.pipe(
      Layer.provide(
        Layer.mergeAll(
          GitHubConnectionStoreLive,
          CreditLedgerServiceLive,
          MeshServiceLive,
          EncryptionKeyServiceLive
        )
      )
    )
  )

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

  const IssueTrackerRegistryLive = IssueTrackerRegistry.layerFromTrackers({
    github: makeGitHubIssueTracker(),
    gitlab: makeGitLabIssueTracker(),
    linear: makeLinearIssueTracker(),
    jira: makeJiraIssueTracker()
  })

  const ManagedPolicyLive = ManagedPolicy.layerFromEnv.pipe(Layer.orDie)
  const BrowserSessionVaultLive = BrowserSessionVault.layerFromEnv.pipe(
    Layer.provide(ManagedPolicyLive)
  )
  const ConsumerOAuthServiceLive = ConsumerOAuthService.layerFromEnv.pipe(Layer.provide(BaseStores))
  const ScopedConnectorServiceLive = ScopedConnectorService.layerFromEnv
  const OpenApiConnectorRegistryLive = OpenApiConnectorRegistry.layerFromEnv
  const BriefingServiceLive = BriefingService.layerFromEnv.pipe(Layer.provide(BaseStores))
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
        ScopedConnectorServiceLive,
        OpenApiConnectorRegistryLive,
        WorkspaceService.layerFromEnv
      )
    )
  )

  const AutonomousControlPlane = AutonomousOrchestrator.layerLive.pipe(
    Layer.provideMerge(CoreControlPlane)
  )

  const InteractionServiceLive = InteractionService.layerFromEnv.pipe(
    Layer.provideMerge(CoreControlPlane)
  )
  const ProContextServiceLive = ProContextService.layerFromEnv.pipe(
    Layer.provideMerge(CoreControlPlane)
  )
  const ProGovernanceServiceLive = ProGovernanceService.layerFromEnv.pipe(
    Layer.provideMerge(InteractionServiceLive)
  )
  const ProWorkAndSurfaceServiceLive = ProWorkAndSurfaceService.layerFromEnv.pipe(
    Layer.provideMerge(InteractionServiceLive)
  )
  const TestTimeCapabilityServiceLive = TestTimeCapabilityService.layer.pipe(
    Layer.provideMerge(CapabilityGrantService.layerFromEnv)
  )
  const OpenAgentsCloudRouterLive = OpenAgentsCloudRouter.layerFromEnv.pipe(
    Layer.provideMerge(Layer.mergeAll(CoreControlPlane, TestTimeCapabilityServiceLive))
  )
  const PlatformV1CoreServiceLive = PlatformV1CoreService.layerFromEnv.pipe(
    Layer.provideMerge(OpenAgentsCloudRouterLive)
  )
  const PlatformV1ManagedServiceLive = PlatformV1ManagedService.layerFromEnv.pipe(
    Layer.provideMerge(InteractionServiceLive)
  )
  const WorkloadGovernanceServiceLive = WorkloadGovernanceService.layerFromEnv.pipe(
    Layer.provideMerge(Layer.mergeAll(ActionInvokeServiceLive, InteractionServiceLive))
  )
  const AutonomousSubstrateServiceLive = AutonomousSubstrateService.layerFromEnv.pipe(
    Layer.provideMerge(Layer.mergeAll(ActionInvokeServiceLive, CoreControlPlane))
  )
  const WorkspaceDatabaseServiceLive = WorkspaceDatabaseService.layerFromEnv.pipe(
    Layer.provideMerge(ActionInvokeServiceLive)
  )
  const WorkspaceFunctionServiceLive = WorkspaceFunctionService.layerFromEnv.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ActionInvokeServiceLive,
        WorkloadGovernanceServiceLive,
        AutonomousSubstrateServiceLive
      )
    )
  )
  const WorkspaceMachineServiceLive = WorkspaceMachineService.layerFromEnv.pipe(
    Layer.provideMerge(ActionInvokeServiceLive)
  )
  const WorkspaceWebsiteServiceLive = WorkspaceWebsiteService.layerFromEnv.pipe(
    Layer.provideMerge(Layer.mergeAll(ActionInvokeServiceLive, WorkspaceMachineServiceLive))
  )
  const WorkspaceKnowledgeAndTelemetryServiceLive =
    WorkspaceKnowledgeAndTelemetryService.layerFromEnv.pipe(
      Layer.provideMerge(ActionInvokeServiceLive)
    )
  const WorkspaceSessionServiceLive = WorkspaceSessionService.layerFromEnv.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ActionInvokeServiceLive,
        AutonomousSubstrateServiceLive,
        CoreControlPlane
      )
    )
  )
  const WorkspaceMcpConnectionServiceLive =
    WorkspaceMcpConnectionService.layerFromEnv.pipe(
      Layer.provideMerge(Layer.mergeAll(ActionInvokeServiceLive, CoreControlPlane))
    )
  const WorkspaceArchAndSkillsServiceLive =
    WorkspaceArchAndSkillsService.layerFromEnv.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          ActionInvokeServiceLive,
          WorkspaceKnowledgeAndTelemetryServiceLive,
          WorkspaceWebsiteServiceLive
        )
      )
    )
  const WorkspaceBrowserCdpRunnerLive = WorkspaceBrowserCdpRunner.layerFromEnv
  const WorkspaceBrowserServiceLive = WorkspaceBrowserService.layerFromEnv.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ActionInvokeServiceLive,
        AutonomousSubstrateServiceLive,
        BrowserSessionVaultLive,
        WorkspaceBrowserCdpRunnerLive
      )
    )
  )
  const DogfoodSystemsServiceLive = DogfoodSystemsService.layerFromEnv.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ActionInvokeServiceLive,
        AutonomousSubstrateServiceLive,
        InteractionServiceLive
      )
    )
  )
  const RsiBenchmarkSynthesizerLive = RsiBenchmarkSynthesizer.NodeLive
  const RsiConvexControlStoreLive = RsiConvexControlStore.layerFromEnv
  const RsiLoopServiceLive = RsiLoopService.layerFromEnv.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ActionInvokeServiceLive,
        WorkloadGovernanceServiceLive,
        AutonomousSubstrateServiceLive,
        WorkspaceDatabaseServiceLive,
        WorkspaceFunctionServiceLive,
        WorkspaceMachineServiceLive,
        WorkspaceWebsiteServiceLive,
        WorkspaceKnowledgeAndTelemetryServiceLive,
        DogfoodSystemsServiceLive,
        RsiBenchmarkSynthesizerLive,
        RsiConvexControlStoreLive,
        BaseStores
      )
    )
  )
  const ChatControlToolServiceLive = ChatControlToolService.layerFromEnv.pipe(
    Layer.provideMerge(
      Layer.mergeAll(ActionInvokeServiceLive, CoreControlPlane, RsiLoopServiceLive)
    )
  )
  const RsiLlmPrincipalEngineLive = RsiLlmPrincipalEngine.HttpLive.pipe(
    Layer.provide(ApiHttpClientFetchLayer)
  )
  const RsiAutonomousShiftRunnerLive = RsiAutonomousShiftRunner.layerFromEnv.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ActionInvokeServiceLive,
        RsiLoopServiceLive,
        RsiBenchmarkSynthesizerLive,
        BehavioralSurgeryMarketplaceServiceLive,
        RsiLlmPrincipalEngineLive,
        BaseStores
      )
    )
  )
  const RsiSlashCommandDispatcherLive = RsiSlashCommandDispatcher.layerFromEnv.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ActionInvokeServiceLive,
        CoreControlPlane,
        ChatControlToolServiceLive,
        RsiLoopServiceLive,
        RsiAutonomousShiftRunnerLive
      )
    )
  )
  const ActionCatalogBridgeLayer = ActionCatalogBridgeLive.pipe(
    Layer.provideMerge(Layer.mergeAll(ActionInvokeServiceLive, CoreControlPlane, InteractionServiceLive))
  )

  const SlackAgentServiceLive = SlackAgentService.layerFromEnv.pipe(
    Layer.provideMerge(InteractionServiceLive)
  )
  const SubstrateSchedulerDaemonLive = SubstrateSchedulerDaemon.layerFromEnv.pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        ActionInvokeServiceLive,
        AutonomousSubstrateServiceLive,
        WorkspaceFunctionServiceLive,
        WorkspaceMachineServiceLive,
        DogfoodSystemsServiceLive,
        RsiAutonomousShiftRunnerLive,
        SlackAgentServiceLive,
        BaseStores
      )
    )
  )
  const SubstrateSchedulerDaemonFiberLive = SubstrateSchedulerDaemon.daemonFiberLayer.pipe(
    Layer.provide(SubstrateSchedulerDaemonLive)
  )
  const AttentionRoutingServiceLive = AttentionRoutingService.layerFromEnv.pipe(
    Layer.provideMerge(InteractionServiceLive)
  )

  const ControlPlaneServices = Layer.mergeAll(
    ProjectCoordinator.layer.pipe(Layer.provideMerge(AutonomousControlPlane)),
    InteractionServiceLive,
    AttentionRoutingServiceLive,
    ImplicitFeedbackHarvesterService.Live.pipe(Layer.provideMerge(AttentionRoutingServiceLive)),
    ProContextServiceLive,
    ProGovernanceServiceLive,
    ProWorkAndSurfaceServiceLive,
    OpenAgentsCloudRouterLive,
    PlatformV1CoreServiceLive,
    PlatformV1ManagedServiceLive,
    ActionInvokeServiceLive,
    WorkloadGovernanceServiceLive,
    AutonomousSubstrateServiceLive,
    WorkspaceDatabaseServiceLive,
    WorkspaceFunctionServiceLive,
    WorkspaceMachineServiceLive,
    WorkspaceWebsiteServiceLive,
    WorkspaceKnowledgeAndTelemetryServiceLive,
    WorkspaceSessionServiceLive,
    WorkspaceMcpConnectionServiceLive,
    ChatControlToolServiceLive,
    WorkspaceArchAndSkillsServiceLive,
    WorkspaceBrowserServiceLive,
    DogfoodSystemsServiceLive,
    BehavioralSurgeryMarketplaceServiceLive,
    RsiBenchmarkSynthesizerLive,
    RsiConvexControlStoreLive,
    RsiLlmPrincipalEngineLive,
    RsiLoopServiceLive,
    RsiAutonomousShiftRunnerLive,
    RsiSlashCommandDispatcherLive,
    ActionCatalogBridgeLayer,
    SlackAgentServiceLive,
    SubstrateSchedulerDaemonLive,
    SubstrateSchedulerDaemonFiberLive,
    (() => {
      const promiseLedgerLayer = PromiseLedgerService.Live.pipe(
        Layer.provideMerge(Layer.mergeAll(BaseStores, InteractionServiceLive))
      )
      const operatorRoleLayer = OperatorRoleService.Live.pipe(
        Layer.provideMerge(promiseLedgerLayer)
      )
      return OperatorInboxService.Live.pipe(
        Layer.provideMerge(Layer.mergeAll(operatorRoleLayer, ApiHttpClientFetchLayer))
      )
    })(),
    WorkflowService.layerFromControlPlane.pipe(
      Layer.provideMerge(WorkflowPersistence.layerFromEnv),
      Layer.provideMerge(CoreControlPlane),
      Layer.provideMerge(RemoteRuntimeAdapterLive)
    ),
    SourceControlRegistryLive.pipe(Layer.provideMerge(CoreStoresWithGitHub)),
    PullRequestReviewGuideService.layer.pipe(Layer.provideMerge(BaseStores)),
    IssueTrackerRegistryLive,
    IssueThreadLinkStore.layerMemory,
    WorkspaceService.layerFromEnv,
    ManagedPolicyLive,
    BrowserSessionVaultLive,
    ConsumerOAuthServiceLive,
    ScopedConnectorServiceLive,
    BriefingServiceLive,
    AcpRegistryLive,
    AgentRuntimeStoreLive,
    HybridOffloadRouterLive,
    NostrIdentityServiceLive,
    AtifPrivacyServiceLive,
    RemoteRuntimeAdapterLive,
    GitPushHookGuard.layer,
    SecretProviderRegistryLive,
    PublicProjectService.layerLive.pipe(Layer.provideMerge(BaseStores)),
    SarahFunnelService.layerLive.pipe(Layer.provideMerge(BaseStores)),
    SwarmXpRewardsServiceLive,
    MeshServiceLive,
    StatusTelemetryServiceLive.pipe(
      Layer.provideMerge(Layer.mergeAll(BaseStores, MeshServiceLive))
    ),
    SarahEp289Service.layerLive.pipe(
      Layer.provideMerge(
        Layer.mergeAll(
          BaseStores,
          OpenAgentsCloudRouterLive,
          TestTimeCapabilityServiceLive,
          ActionInvokeServiceLive,
          ActionCatalogBridgeLayer
        )
      )
    ),
    CompanyAlignmentLoraService.layerFromEnv.pipe(Layer.provideMerge(BaseStores)),
    TestTimeCapabilityServiceLive,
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
    TeamDocsQueriesSsr,
    DesktopHostsQuery.layerSsr,
    TeamsQuery.layerSsr,
    TeamDetailsQuery.layerSsr,
    ProjectsQuery.layerSsr,
    ProjectWorkspaceQuery.layerSsr,
    ProjectMcpStateQuery.layerSsr,
    ProjectWorkflowsQuery.layerSsr,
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
    ConsumerAppsQueriesSsr,
    MobilePushQueriesSsr,
    SourceControlQueriesSsr,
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
    })
  ).pipe(Layer.provide([SessionStream.layerSsr, WorkspaceQueriesServer, SessionCommandsNoop]))

  return Layer.mergeAll(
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
    SessionControlRoutes,
    TeamsRoutes,
    TeamDocsRoutes,
    ProjectsRoutes,
    InteractionsRoutes,
    ProContextRoutes,
    ProGovernanceRoutes,
    ProWorkAndSurfaceRoutes,
    PlatformV1CoreRoutes,
    PlatformV1ManagedRoutes,
    ActionInvokeRoutes,
    AutonomousSubstrateRoutes,
    SlackAgentRoutes,
    SlackAgentWavesRoutes,
    OperatorRolesRoutes,
    OperatorInboxRoutes,
    ProjectAutomationRoutes,
    DesktopHostRoutes,
    MemoryChatInternalRoutes,
    TraceRoutes,
    MobilePushRoutes,
    StripeCreditsRoutes,
    ProAudioRoutes,
    VoiceClusterRoutes,
    EmbeddingsRoutes,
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
    ConsumerOAuthRoutes,
    ScopedConnectorsRoutes,
    OpenApiConnectorRoutes,
    BriefingRoutes,
    NostrIdentityRoutes,
    SourceControlRoutes,
    WorkspaceProxyRoutes,
    WorkbenchRoutes,
    ProviderExecutionRoutes,
    WorkflowRoutes,
    SecretRoutes,
    DiagnosticsRoutes,
    EncryptionRoutes,
    CompanyAlignmentLoraRoutes,
    SwarmXpRoutes,
    MeshRoutes,
    StatusRoutes,
    AgentDeviceAuthRoutes,
    AgentSelfRegistrationRoutes,
    CapabilityRoutes,
    WebReaderRoutes,
    InferenceRoutes,
    UpdateRoutes,
    PublicProjectRoutes,
    SarahRoutes,
    SarahEp289Routes,
    SarahPrivateRoutes,
    McpHttpRoutes,
    McpGatewayRoutes,
    layerHttp(App, {
      routes: AppRoute,
      document
    }).pipe(Layer.provide([SessionStream.layerSsr, WorkspaceQueriesServer, SessionCommandsNoop]))
  ).pipe(Layer.provide([ControlPlaneServices, HttpServer.layerServices]))
}
