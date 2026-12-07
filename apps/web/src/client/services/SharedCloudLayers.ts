import { Effect, Layer } from "effect"
import type { ProjectWorkspaceBundle } from "@openagentsinc/shared/teams-projects.ts"
import { MobilePushCommandsBrowser } from "../commands/MobilePushCommands.ts"
import { ProviderAccountCommandsBrowser } from "../commands/ProviderAccountCommands.ts"
import { RuntimeCommandsBrowser } from "../commands/RuntimeCommands.ts"
import { SourceControlCommandsBrowser } from "../commands/SourceControlCommands.ts"
import {
  AcceptTeamInvitationCommand,
  AddLibraryCommentCommand,
  AnswerProjectThreadCommand,
  ApproveCommand,
  ArchiveProjectCommand,
  CallMcpAppToolCommand,
  CommandAck,
  CreateConversationCommand,
  CreateTeamCommand,
  DeleteEnvironmentCommand,
  DeleteLibraryItemCommand,
  DeleteProjectCommand,
  DeleteProjectMcpConnectorCommand,
  DeleteRoutineCommand,
  DisconnectGitHubCommand,
  EditQueuedTurnCommand,
  EnqueueTurnCommand,
  HandoffTargetCommand,
  InviteTeamMemberCommand,
  LaunchCoordinatorPlanCommand,
  LaunchMultiModelCommand,
  LogoutCommand,
  MergePullRequestCommand,
  MintDesktopTokenCommand,
  PatchProjectThreadCommand,
  PatchPullRequestCommand,
  PromoteQueuedTurnCommand,
  RemoveQueuedTurnCommand,
  RemoveTeamMemberCommand,
  ResetCloudSyncCommand,
  RespondMcpElicitationCommand,
  RevokeDesktopHostCommand,
  RevokeTeamInvitationCommand,
  RunRoutineNowCommand,
  SaveEnvironmentCommand,
  SaveProjectCommand,
  SendCoordinatorMessageCommand,
  SpawnProjectThreadCommand,
  StartMagicAuthCommand,
  StartProjectMcpOAuthCommand,
  StartTurnCommand,
  SteerCommand,
  StopCommand,
  SwitchProviderCommand,
  SwitchRuntimeCommand,
  SyncProjectPullRequestsCommand,
  ToggleConnectorCommand,
  ToggleRoutineCommand,
  UpdateConversationMetaCommand,
  UpdateProjectMemoryCommand,
  UpdateTeamCommand,
  UpdateTeamMemberRoleCommand,
  UploadLibraryFileCommand,
  UpsertLibraryItemCommand,
  UpsertProjectMcpConnectorCommand,
  UpsertPullRequestCommand,
  UpsertRoutineCommand,
  VerifyMagicAuthCommand,
  WorkflowCommandsBrowser
} from "../commands/SessionCommands.ts"
import {
  BriefingCommandsBrowser,
  BriefingsQueriesBrowser
} from "../queries/BriefingQueries.ts"
import {
  BrowserSessionCommandsBrowser,
  BrowserSessionQueriesBrowser
} from "../queries/BrowserSessionQueries.ts"
import {
  ConsumerAppsCommandsBrowser,
  ConsumerAppsQueriesBrowser
} from "../queries/ConsumerAppQueries.ts"
import {
  DesktopCommandsDesktop,
  DesktopCommandsWeb,
  DesktopQueriesDesktop,
  DesktopQueriesWeb
} from "../queries/DesktopQueries.ts"
import {
  DiagnosticsCommandsBrowser,
  DiagnosticsQueriesBrowser
} from "../queries/DiagnosticsQueries.ts"
import { MobilePushQueriesConvexBrowser } from "../queries/MobilePushQueries.ts"
import { PublicProjectQueriesBrowser } from "../queries/PublicProjectQueries.ts"
import {
  ProviderAccountQueriesConvexBrowser,
  ProviderAccountQueriesDesktopConvex
} from "../queries/ProviderAccountQueries.ts"
import { RuntimeQueriesBrowser } from "../queries/RuntimeQueries.ts"
import {
  SovereignIdentityCommandsBrowser,
  SovereignIdentityQueriesBrowser
} from "../queries/SovereignIdentityQueries.ts"
import { SourceControlQueriesBrowser } from "../queries/SourceControlQueries.ts"
import { SessionStream } from "../queries/SessionStream.ts"
import {
  AccountBalancesQuery,
  AuthStatusQuery,
  ConversationsQuery,
  ConversationsStreamQuery,
  DesktopHostsQuery,
  EnvironmentsQuery,
  HealthQuery,
  IntrospectQuery,
  ProjectMcpStateQuery,
  ProjectsQuery,
  ProjectWorkflowsQuery,
  ProjectWorkspaceQuery,
  TeamDetailsQuery,
  TeamsQuery,
  UsageSummaryQuery
} from "../queries/WorkspaceQueries.ts"
import { WorkspaceDiffQuery, WorkspaceFileQuery, WorkspaceTreeQuery } from "../queries/WorkspaceFileQueries.ts"
import { ConvexBrowserClient } from "./ConvexClientLayer.ts"
import { LocalCache } from "./LocalCache.ts"
import {
  PlatformCapabilities,
  PlatformCapabilitiesQuery
} from "./PlatformCapabilities.ts"
import { TeamDocsLayersConvex } from "../queries/TeamDocsQueries.ts"

export interface SharedCloudQueryHooks {
  readonly onProjectWorkspaceLoaded?: ((bundle: ProjectWorkspaceBundle) => void) | undefined
  readonly isSignedOut?: (() => Effect.Effect<boolean>) | undefined
}

export interface SharedCloudCommandHooks {
  readonly onCloudSessionCreated?: ((sessionId: string) => void) | undefined
}

export interface SyncInfraOptions {
  readonly convex?: Layer.Layer<ConvexBrowserClient> | undefined
  readonly cache?: Layer.Layer<LocalCache> | undefined
}

export interface WebMobileClientLayerOptions extends SyncInfraOptions {
  readonly surface: "web" | "mobile" | "desktop"
  readonly capabilities?: Layer.Layer<PlatformCapabilities> | undefined
}

/**
 * Single shared Convex + LocalCache infrastructure layer for a client runtime.
 */
export const makeSyncInfraLayer = (opts?: SyncInfraOptions) =>
  Layer.mergeAll(
    opts?.convex ?? ConvexBrowserClient.layerBrowser,
    opts?.cache ?? LocalCache.layerBrowser
  )

/**
 * Canonical multi-surface cloud control-plane queries shared identically by Web,
 * Mobile, and Desktop. Adding a new cloud query here automatically wires all
 * three surfaces without drifting back to stubs.
 */
export const makeSharedCloudQueriesLayer = (hooks?: SharedCloudQueryHooks) => {
  const signedOutOpts =
    hooks?.isSignedOut !== undefined ? { isSignedOut: hooks.isSignedOut } : undefined
  return Layer.mergeAll(
    // Team docs: the queries and the commands, on Convex with REST polling behind it.
    TeamDocsLayersConvex,
    DesktopHostsQuery.makeLayerConvex(signedOutOpts),
    TeamsQuery.makeLayerConvex(signedOutOpts),
    TeamDetailsQuery.makeLayerConvex(signedOutOpts),
    ProjectsQuery.makeLayerConvex(signedOutOpts),
    ProjectWorkspaceQuery.makeLayerConvex(hooks?.onProjectWorkspaceLoaded, signedOutOpts),
    ProjectMcpStateQuery.makeLayerBrowser(signedOutOpts),
    ProjectWorkflowsQuery.makeLayerBrowser(signedOutOpts),
    DiagnosticsQueriesBrowser,
    RuntimeQueriesBrowser,
    BrowserSessionQueriesBrowser,
    ConsumerAppsQueriesBrowser,
    BriefingsQueriesBrowser,
    SovereignIdentityQueriesBrowser,
    SourceControlQueriesBrowser,
    PublicProjectQueriesBrowser,
    PlatformCapabilitiesQuery.layerFromService
  )
}

export const SharedCloudQueriesLayer = makeSharedCloudQueriesLayer()

/**
 * Canonical multi-surface cloud control-plane commands (all 37 cloud mutations
 * across Environments, GitHub, Desktop Hosts, Teams, Projects, Coordinator,
 * Threads, PRs, Library, Routines, Connectors, Hosted MCP, and Memory plus the
 * 5 BYO Provider Account commands). Shared identically by Web, Mobile, and Desktop.
 */
export const makeSharedCloudCommandsLayer = (hooks?: SharedCloudCommandHooks) => {
  const onCloudSession = hooks?.onCloudSessionCreated

  const sendCoordinatorLayer =
    onCloudSession !== undefined
      ? SendCoordinatorMessageCommand.toLayer((args) =>
        SendCoordinatorMessageCommand.runBrowser(args).pipe(
          Effect.tap((ack) =>
            Effect.sync(() => {
              if (ack._tag === "Handled") {
                onCloudSession(ack.response.coordinatorConversationId)
                for (const id of ack.response.spawnedThreadIds) {
                  onCloudSession(id)
                }
                if (ack.response.routedThreadId) {
                  onCloudSession(ack.response.routedThreadId)
                }
              }
            })
          )
        )
      )
      : SendCoordinatorMessageCommand.layerBrowser

  const launchCoordinatorPlanLayer =
    onCloudSession !== undefined
      ? LaunchCoordinatorPlanCommand.toLayer((args) =>
        LaunchCoordinatorPlanCommand.runBrowser(args).pipe(
          Effect.tap((ack) =>
            Effect.sync(() => {
              if (ack._tag === "Handled") {
                onCloudSession(ack.response.coordinatorConversationId)
                for (const id of ack.response.spawnedThreadIds) {
                  onCloudSession(id)
                }
              }
            })
          )
        )
      )
      : LaunchCoordinatorPlanCommand.layerBrowser

  const spawnProjectThreadLayer =
    onCloudSession !== undefined
      ? SpawnProjectThreadCommand.toLayer((args) =>
        SpawnProjectThreadCommand.runBrowser(args).pipe(
          Effect.tap((ack) =>
            Effect.sync(() => {
              if (ack._tag === "Spawned") {
                onCloudSession(ack.thread.conversationId)
              }
            })
          )
        )
      )
      : SpawnProjectThreadCommand.layerBrowser

  const runRoutineNowLayer =
    onCloudSession !== undefined
      ? RunRoutineNowCommand.toLayer((args) =>
        RunRoutineNowCommand.runBrowser(args).pipe(
          Effect.tap((ack) =>
            Effect.sync(() => {
              if (ack._tag === "Spawned") {
                onCloudSession(ack.thread.conversationId)
              }
            })
          )
        )
      )
      : RunRoutineNowCommand.layerBrowser

  const launchMultiModelLayer =
    onCloudSession !== undefined
      ? LaunchMultiModelCommand.toLayer((args) =>
        LaunchMultiModelCommand.runBrowser(args).pipe(
          Effect.tap((ack) =>
            Effect.sync(() => {
              if (ack._tag === "Launched") {
                for (const s of ack.sessions) {
                  onCloudSession(s.sessionId)
                }
              }
            })
          )
        )
      )
      : LaunchMultiModelCommand.layerBrowser

  return Layer.mergeAll(
    // Portable Context Handoffs & Parallel Multi-Model Launch (4)
    SwitchProviderCommand.layerBrowser,
    SwitchRuntimeCommand.layerBrowser,
    HandoffTargetCommand.layerBrowser,
    launchMultiModelLayer,
    // Environments, GitHub & Enrolled Hosts (5)
    SaveEnvironmentCommand.layerBrowser,
    DeleteEnvironmentCommand.layerBrowser,
    DisconnectGitHubCommand.layerBrowser,
    MintDesktopTokenCommand.layerBrowser,
    RevokeDesktopHostCommand.layerBrowser,
    // Teams & Invitations (7)
    CreateTeamCommand.layerBrowser,
    UpdateTeamCommand.layerBrowser,
    InviteTeamMemberCommand.layerBrowser,
    UpdateTeamMemberRoleCommand.layerBrowser,
    RemoveTeamMemberCommand.layerBrowser,
    AcceptTeamInvitationCommand.layerBrowser,
    RevokeTeamInvitationCommand.layerBrowser,
    // Projects CRUD (3)
    SaveProjectCommand.layerBrowser,
    ArchiveProjectCommand.layerBrowser,
    DeleteProjectCommand.layerBrowser,
    // Project Coordinator & Threads (5)
    sendCoordinatorLayer,
    launchCoordinatorPlanLayer,
    AnswerProjectThreadCommand.layerBrowser,
    spawnProjectThreadLayer,
    PatchProjectThreadCommand.layerBrowser,
    // Project Pull Requests (4)
    UpsertPullRequestCommand.layerBrowser,
    SyncProjectPullRequestsCommand.layerBrowser,
    MergePullRequestCommand.layerBrowser,
    PatchPullRequestCommand.layerBrowser,
    // Project Library (4)
    UpsertLibraryItemCommand.layerBrowser,
    UploadLibraryFileCommand.layerBrowser,
    AddLibraryCommentCommand.layerBrowser,
    DeleteLibraryItemCommand.layerBrowser,
    // Project Routines (4)
    UpsertRoutineCommand.layerBrowser,
    ToggleRoutineCommand.layerBrowser,
    runRoutineNowLayer,
    DeleteRoutineCommand.layerBrowser,
    // Project Connectors & Hosted MCP (6)
    ToggleConnectorCommand.layerBrowser,
    UpsertProjectMcpConnectorCommand.layerBrowser,
    DeleteProjectMcpConnectorCommand.layerBrowser,
    StartProjectMcpOAuthCommand.layerBrowser,
    RespondMcpElicitationCommand.layerBrowser,
    CallMcpAppToolCommand.layerBrowser,
    // Project Memory (1)
    UpdateProjectMemoryCommand.layerBrowser,
    // Multi-Provider Durable Workflows (5)
    WorkflowCommandsBrowser,
    // Multi-Forge Source Control, AI Review Guides & Issue Trackers (13)
    SourceControlCommandsBrowser,
    // Multi-Provider Connected Accounts (5) & Connected Runtimes (2)
    ProviderAccountCommandsBrowser,
    RuntimeCommandsBrowser,
    BrowserSessionCommandsBrowser,
    ConsumerAppsCommandsBrowser,
    BriefingCommandsBrowser,
    SovereignIdentityCommandsBrowser,
    // Mobile Push & Notification Preferences (3)
    MobilePushCommandsBrowser,
    // Diagnostics & OTLP Export (1)
    DiagnosticsCommandsBrowser
  )
}

export const SharedCloudCommandsLayer = makeSharedCloudCommandsLayer()

export const makeResetCloudSyncCommandLayer = (
  onReset?: (() => void) | undefined
) =>
  ResetCloudSyncCommand.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      return () =>
        Effect.gen(function*() {
          yield* convex.clearAuthCache().pipe(Effect.ignore)
          if (onReset !== undefined) {
            onReset()
          }
          return CommandAck.Ok()
        })
    })
  )

const WebMobileAuthCommandsLayer = Layer.mergeAll(
  StartMagicAuthCommand.layerBrowser,
  VerifyMagicAuthCommand.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      return (args) =>
        VerifyMagicAuthCommand.runBrowser(args).pipe(
          Effect.tap((ack) =>
            ack._tag === "Verified"
              ? convex.clearAuthCache().pipe(Effect.ignore)
              : Effect.void
          )
        )
    })
  ),
  LogoutCommand.toLayer(
    Effect.gen(function*() {
      const convex = yield* ConvexBrowserClient
      const cache = yield* LocalCache
      return () =>
        LogoutCommand.runBrowser().pipe(
          Effect.tap(() =>
            Effect.all([
              convex.clearAuthCache().pipe(Effect.ignore),
              cache.setLastAccountId(null).pipe(Effect.ignore)
            ])
          )
        )
    })
  ),
  makeResetCloudSyncCommandLayer()
)

/**
 * Unified Web, Mobile & Electron Desktop client runtime layers built from ONE shared
 * SyncInfra + PlatformCapabilities + SharedCloudQueriesLayer + SharedCloudCommandsLayer.
 */
export const makeWebMobileClientLayers = (opts: WebMobileClientLayerOptions) => {
  const infra = Layer.mergeAll(
    makeSyncInfraLayer(opts),
    opts.capabilities ??
      (opts.surface === "mobile"
        ? PlatformCapabilities.layerMobile
        : opts.surface === "desktop"
          ? PlatformCapabilities.layerDesktop
          : PlatformCapabilities.layerWeb)
  )

  return Layer.mergeAll(
    SessionStream.layerConvex,
    SharedCloudQueriesLayer,
    AuthStatusQuery.layerBrowser,
    ConversationsQuery.layerConvex,
    ConversationsStreamQuery.layerConvex,
    EnvironmentsQuery.layerConvex,
    HealthQuery.layerBrowser,
    WorkspaceTreeQuery.layerBrowser,
    WorkspaceFileQuery.layerBrowser,
    WorkspaceDiffQuery.layerBrowser,
    AccountBalancesQuery.layerConvex,
    UsageSummaryQuery.layerBrowser,
    IntrospectQuery.layerBrowser,
    opts.surface === "desktop" ? DesktopQueriesDesktop : DesktopQueriesWeb,
    opts.surface === "desktop"
      ? ProviderAccountQueriesDesktopConvex
      : ProviderAccountQueriesConvexBrowser,
    MobilePushQueriesConvexBrowser,
    SharedCloudCommandsLayer,
    StartTurnCommand.layerBrowser,
    EnqueueTurnCommand.layerBrowser,
    EditQueuedTurnCommand.layerBrowser,
    RemoveQueuedTurnCommand.layerBrowser,
    PromoteQueuedTurnCommand.layerBrowser,
    ApproveCommand.layerBrowser,
    SteerCommand.layerBrowser,
    StopCommand.layerBrowser,
    CreateConversationCommand.layerBrowser,
    UpdateConversationMetaCommand.layerBrowser,
    WebMobileAuthCommandsLayer,
    opts.surface === "desktop" ? DesktopCommandsDesktop : DesktopCommandsWeb
  ).pipe(Layer.provideMerge(infra))
}

export const makeWebClientLayers = (
  opts?: Omit<WebMobileClientLayerOptions, "surface">
) => makeWebMobileClientLayers({ ...opts, surface: "web" })

export const makeMobileClientLayers = (
  opts?: Omit<WebMobileClientLayerOptions, "surface">
) => makeWebMobileClientLayers({ ...opts, surface: "mobile" })

export const makeDesktopClientLayers = (
  opts?: Omit<WebMobileClientLayerOptions, "surface">
) => makeWebMobileClientLayers({ ...opts, surface: "desktop" })
