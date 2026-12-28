import { Effect, Layer } from "effect"
import { ProviderAccountCommandsBrowser } from "../commands/ProviderAccountCommands.ts"
import { RuntimeCommandsBrowser } from "../commands/RuntimeCommands.ts"
import {
  AcceptTeamInvitationCommand,
  ApproveCommand,
  CallMcpAppToolCommand,
  CommandAck,
  CreateConversationCommand,
  CreateTeamCommand,
  DeleteEnvironmentCommand,
  DisconnectGitHubCommand,
  EditQueuedTurnCommand,
  EnqueueTurnCommand,
  HandoffTargetCommand,
  InviteTeamMemberCommand,
  LaunchMultiModelCommand,
  LogoutCommand,
  MintDesktopTokenCommand,
  PromoteQueuedTurnCommand,
  RemoveQueuedTurnCommand,
  RemoveTeamMemberCommand,
  ResetCloudSyncCommand,
  RespondMcpElicitationCommand,
  RevokeDesktopHostCommand,
  RevokeTeamInvitationCommand,
  SaveEnvironmentCommand,
  StartMagicAuthCommand,
  StartTurnCommand,
  SteerCommand,
  StopCommand,
  SwitchProviderCommand,
  SwitchRuntimeCommand,
  UpdateConversationMetaCommand,
  UpdateTeamCommand,
  UpdateTeamMemberRoleCommand,
  VerifyMagicAuthCommand
} from "../commands/SessionCommands.ts"
import {
  BrowserSessionCommandsBrowser,
  BrowserSessionQueriesBrowser
} from "../queries/BrowserSessionQueries.ts"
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
import { PublicProjectQueriesBrowser } from "../queries/PublicProjectQueries.ts"
import {
  ProviderAccountQueriesConvexBrowser,
  ProviderAccountQueriesDesktopConvex
} from "../queries/ProviderAccountQueries.ts"
import { RuntimeQueriesBrowser } from "../queries/RuntimeQueries.ts"
import { SovereignIdentityCommandsBrowser } from "../queries/SovereignIdentityQueries.ts"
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
  NetworkUsageQuery,
  TeamDetailsQuery,
  TeamsQuery,
  UsageSummaryQuery
} from "../queries/WorkspaceQueries.ts"
import { WorkspaceDiffQuery, WorkspaceFileQuery, WorkspaceTreeQuery } from "../queries/WorkspaceFileQueries.ts"
import { ConvexBrowserClient } from "./ConvexClientLayer.ts"
import { EffuseLiveClientLayer, EffuseLiveClientService } from "./EffuseLiveClientLayer.ts"
import { LocalCache } from "./LocalCache.ts"
import {
  PlatformCapabilities,
  PlatformCapabilitiesQuery
} from "./PlatformCapabilities.ts"

export interface SharedCloudQueryHooks {
  readonly isSignedOut?: (() => Effect.Effect<boolean>) | undefined
}

export interface SharedCloudCommandHooks {
  readonly onCloudSessionCreated?: ((sessionId: string) => void) | undefined
}

export interface SyncInfraOptions {
  readonly convex?: Layer.Layer<ConvexBrowserClient> | undefined
  readonly effuse?: Layer.Layer<EffuseLiveClientService> | undefined
  readonly cache?: Layer.Layer<LocalCache> | undefined
}

export interface WebMobileClientLayerOptions extends SyncInfraOptions {
  readonly surface: "web" | "mobile" | "desktop"
  readonly capabilities?: Layer.Layer<PlatformCapabilities> | undefined
}

/**
 * Single shared EffuseLiveClientLayer + LocalCache infrastructure layer for a client runtime.
 */
export const makeSyncInfraLayer = (opts?: SyncInfraOptions) =>
  Layer.mergeAll(
    opts?.effuse ?? EffuseLiveClientLayer,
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
    DesktopHostsQuery.makeLayerConvex(signedOutOpts),
    TeamsQuery.makeLayerConvex(signedOutOpts),
    TeamDetailsQuery.makeLayerConvex(signedOutOpts),
    DiagnosticsQueriesBrowser,
    PublicProjectQueriesBrowser,
    RuntimeQueriesBrowser,
    BrowserSessionQueriesBrowser,
    PlatformCapabilitiesQuery.layerFromService
  )
}

export const SharedCloudQueriesLayer = makeSharedCloudQueriesLayer()

/**
 * Canonical multi-surface cloud control-plane commands shared across Web and Desktop.
 */
export const makeSharedCloudCommandsLayer = (hooks?: SharedCloudCommandHooks) => {
  const onCloudSession = hooks?.onCloudSessionCreated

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
    SwitchProviderCommand.layerBrowser,
    SwitchRuntimeCommand.layerBrowser,
    HandoffTargetCommand.layerBrowser,
    launchMultiModelLayer,
    SaveEnvironmentCommand.layerBrowser,
    DeleteEnvironmentCommand.layerBrowser,
    DisconnectGitHubCommand.layerBrowser,
    MintDesktopTokenCommand.layerBrowser,
    RevokeDesktopHostCommand.layerBrowser,
    CreateTeamCommand.layerBrowser,
    UpdateTeamCommand.layerBrowser,
    InviteTeamMemberCommand.layerBrowser,
    UpdateTeamMemberRoleCommand.layerBrowser,
    RemoveTeamMemberCommand.layerBrowser,
    AcceptTeamInvitationCommand.layerBrowser,
    RevokeTeamInvitationCommand.layerBrowser,
    RespondMcpElicitationCommand.layerBrowser,
    CallMcpAppToolCommand.layerBrowser,
    ProviderAccountCommandsBrowser,
    RuntimeCommandsBrowser,
    BrowserSessionCommandsBrowser,
    SovereignIdentityCommandsBrowser,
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
    UsageSummaryQuery.layerConvex,
    NetworkUsageQuery.layerConvex,
    IntrospectQuery.layerBrowser,
    opts.surface === "desktop" ? DesktopQueriesDesktop : DesktopQueriesWeb,
    opts.surface === "desktop"
      ? ProviderAccountQueriesDesktopConvex
      : ProviderAccountQueriesConvexBrowser,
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
