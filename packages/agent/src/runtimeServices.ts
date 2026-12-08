// Firm reason: 6 (Approved packages/ & apps/ TypeScript Effect v4 workspace exception #14167/#14190)
/**
 * Scoped Effect v4 `Context.Service` + `Layer.effect` bindings for core
 * `@openagentsinc/agent` runtime orchestrators (#14501).
 *
 * Every layer ties underlying HTTP servers, child processes, UDP/WebSocket
 * transports, LSP services, and OpenCode scopes to `Effect.acquireRelease`
 * so `Scope` teardown guarantees deterministic cleanup.
 */
import { Context, Effect, Layer } from "effect"
import {
  OpenAgentsEngine,
  type OpenAgentsEngineOptions
} from "./OpenAgentsEngine.ts"
import {
  AgentEngineBootError,
  AgentTurnError,
  DaemonRunnerError,
  ExternalDelegateError,
  LspWorkspaceError,
  RemoteTunnelError,
  SessionMcpHostError
} from "./engine/agentRuntimeErrors.ts"
import {
  AntigravityDelegateManager,
  type AntigravityDelegateManagerDeps
} from "./delegates/antigravityDelegateManager.ts"
import {
  ClaudeDelegateManager,
  type ClaudeDelegateManagerDeps
} from "./delegates/claudeDelegateManager.ts"
import { LspWorkspaceManager } from "./lspNamespace.ts"
import { SessionMcpHost, type SessionMcpHostOptions } from "./mcp/sessionMcpHost.ts"
import { AgentQControlCoordinator } from "./q/programmaticControl.ts"
import {
  RemoteTunnelTransport,
  type ConnectRemoteTunnelOptions
} from "./q/remoteTunnelTransport.ts"
import {
  DetachedAgentRunnerClient,
  type DetachedAgentRunnerClientOptions
} from "./runner/detachedRunnerClient.ts"

export {
  AgentEngineBootError,
  DaemonRunnerError,
  ExternalDelegateError,
  LspWorkspaceError,
  RemoteTunnelError,
  SessionMcpHostError
}

export class OpenAgentsEngineService extends Context.Service<
  OpenAgentsEngineService,
  OpenAgentsEngine
>()("@openagentsinc/agent/OpenAgentsEngineService") {}

/**
 * Builds a scoped Effect `Layer` providing a booted `OpenAgentsEngine`,
 * automatically calling `engine.close()` when the enclosing `Scope` closes.
 */
export const makeOpenAgentsEngineLayer = (
  options: OpenAgentsEngineOptions,
  opts?: { readonly autoStart?: boolean | undefined }
): Layer.Layer<OpenAgentsEngineService, AgentEngineBootError> =>
  Layer.effect(
    OpenAgentsEngineService,
    Effect.acquireRelease(
      Effect.gen(function* () {
        const engine = new OpenAgentsEngine(options)
        if (opts?.autoStart !== false) {
          yield* engine.startEffect
        }
        return engine
      }),
      (engine) =>
        Effect.tryPromise({
          try: () => engine.close(),
          catch: (err) => new AgentTurnError({ message: err instanceof Error ? err.message : String(err), cause: err })
        }).pipe(
          Effect.catch((err) =>
            Effect.logDebug("OpenAgentsEngineService.close ignored teardown error", {
              reason: err.message
            })
          )
        )
    )
  )

export class SessionMcpHostService extends Context.Service<
  SessionMcpHostService,
  SessionMcpHost
>()("@openagentsinc/agent/SessionMcpHostService") {}

/**
 * Builds a scoped Effect `Layer` providing a started loopback `SessionMcpHost`.
 * Closes the loopback `http.Server` and revokes active relays on `Scope` close.
 */
export const makeSessionMcpHostLayer = (
  options: SessionMcpHostOptions,
  opts?: { readonly autoStart?: boolean | undefined }
): Layer.Layer<SessionMcpHostService, SessionMcpHostError> =>
  Layer.effect(
    SessionMcpHostService,
    Effect.acquireRelease(
      Effect.gen(function* () {
        const host = new SessionMcpHost(options)
        if (opts?.autoStart !== false) {
          yield* Effect.tryPromise({
            try: () => host.start(),
            catch: (err) =>
              new SessionMcpHostError({
                message: err instanceof Error ? err.message : String(err),
                cause: err
              })
          })
        }
        return host
      }),
      (host) =>
        Effect.tryPromise({
          try: () => host.close(),
          catch: (err) => new SessionMcpHostError({ message: err instanceof Error ? err.message : String(err), cause: err })
        }).pipe(
          Effect.catch((err) =>
            Effect.logDebug("SessionMcpHostService.close ignored teardown error", {
              reason: err.message
            })
          )
        )
    )
  )

export class ClaudeDelegateManagerService extends Context.Service<
  ClaudeDelegateManagerService,
  ClaudeDelegateManager
>()("@openagentsinc/agent/ClaudeDelegateManagerService") {}

export const makeClaudeDelegateManagerLayer = (
  deps: ClaudeDelegateManagerDeps
): Layer.Layer<ClaudeDelegateManagerService> =>
  Layer.effect(
    ClaudeDelegateManagerService,
    Effect.acquireRelease(
      Effect.sync(() => new ClaudeDelegateManager(deps)),
      (manager) =>
        Effect.tryPromise({
          try: () => manager.close(),
          catch: (err) => new ExternalDelegateError({ delegate: "claude", message: err instanceof Error ? err.message : String(err), cause: err })
        }).pipe(
          Effect.catch((err) =>
            Effect.logDebug("ClaudeDelegateManagerService.close ignored teardown error", {
              reason: err.message
            })
          )
        )
    )
  )

export class AntigravityDelegateManagerService extends Context.Service<
  AntigravityDelegateManagerService,
  AntigravityDelegateManager
>()("@openagentsinc/agent/AntigravityDelegateManagerService") {}

export const makeAntigravityDelegateManagerLayer = (
  deps: AntigravityDelegateManagerDeps
): Layer.Layer<AntigravityDelegateManagerService> =>
  Layer.effect(
    AntigravityDelegateManagerService,
    Effect.acquireRelease(
      Effect.sync(() => new AntigravityDelegateManager(deps)),
      (manager) =>
        Effect.tryPromise({
          try: () => manager.close(),
          catch: (err) => new ExternalDelegateError({ delegate: "antigravity", message: err instanceof Error ? err.message : String(err), cause: err })
        }).pipe(
          Effect.catch((err) =>
            Effect.logDebug("AntigravityDelegateManagerService.close ignored teardown error", {
              reason: err.message
            })
          )
        )
    )
  )

export class LspWorkspaceManagerService extends Context.Service<
  LspWorkspaceManagerService,
  LspWorkspaceManager
>()("@openagentsinc/agent/LspWorkspaceManagerService") {}

export const makeLspWorkspaceManagerLayer = (): Layer.Layer<LspWorkspaceManagerService> =>
  Layer.effect(
    LspWorkspaceManagerService,
    Effect.acquireRelease(
      Effect.sync(() => new LspWorkspaceManager()),
      (manager) =>
        Effect.sync(() => {
          manager.dispose()
        })
    )
  )

export class RemoteTunnelTransportService extends Context.Service<
  RemoteTunnelTransportService,
  RemoteTunnelTransport
>()("@openagentsinc/agent/RemoteTunnelTransportService") {}

export const makeRemoteTunnelTransportLayer = (
  oat1Invite: string,
  opts: ConnectRemoteTunnelOptions = {}
): Layer.Layer<RemoteTunnelTransportService, RemoteTunnelError> =>
  Layer.effect(
    RemoteTunnelTransportService,
    Effect.acquireRelease(
      Effect.tryPromise({
        try: () => RemoteTunnelTransport.connect(oat1Invite, opts),
        catch: (err) =>
          new RemoteTunnelError({
            message: err instanceof Error ? err.message : String(err),
            cause: err
          })
      }),
      (transport) =>
        Effect.sync(() => {
          transport.close()
        })
    )
  )

export class DetachedAgentRunnerClientService extends Context.Service<
  DetachedAgentRunnerClientService,
  DetachedAgentRunnerClient
>()("@openagentsinc/agent/DetachedAgentRunnerClientService") {}

export const makeDetachedAgentRunnerClientLayer = (
  opts: DetachedAgentRunnerClientOptions
): Layer.Layer<DetachedAgentRunnerClientService> =>
  Layer.effect(
    DetachedAgentRunnerClientService,
    Effect.sync(() => new DetachedAgentRunnerClient(opts))
  )

export class AgentQControlCoordinatorService extends Context.Service<
  AgentQControlCoordinatorService,
  AgentQControlCoordinator
>()("@openagentsinc/agent/AgentQControlCoordinatorService") {}

export const makeAgentQControlCoordinatorLayer = (
  opts: ConstructorParameters<typeof AgentQControlCoordinator>[0]
): Layer.Layer<AgentQControlCoordinatorService> =>
  Layer.effect(
    AgentQControlCoordinatorService,
    Effect.acquireRelease(
      Effect.sync(() => new AgentQControlCoordinator(opts)),
      (coordinator) =>
        Effect.sync(() => {
          coordinator.dispose()
        })
    )
  )
