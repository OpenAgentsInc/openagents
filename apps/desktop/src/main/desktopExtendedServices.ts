// Firm reason: 6 (Scoped Effect v4 Context.Service & Layer.effect bindings for Desktop stores, security/MCP bridges, Psionic controllers & GameBuilder bridge #14520).
import { Context, Effect, Layer } from "effect"
import {
  NativeComputerUseConsentRegistry,
  OutOfProcessComputerUseHelper
} from "./computer-use/computerUseGate.ts"
import { DesktopServiceError } from "./effectErrors.ts"
import {
  createGameBuilderDesktopBridge,
  type GameBuilderDesktopBridge,
  type GameBuilderDesktopBridgeDeps
} from "./gamebuilderBridge.ts"
import {
  createLocalProjectsStore,
  type LocalProjectsStore,
  type LocalProjectsStoreOptions
} from "./localProjectsStore.ts"
import {
  createLocalTranscriptsStore,
  type LocalTranscriptsStore,
  type LocalTranscriptsStoreOptions
} from "./localTranscriptsStore.ts"
import { DesktopMcpAppRegistry } from "./mcp/mcpAppProtocol.ts"
import {
  ProInteractionResumeBridge,
  type ProResumeBridgeDeps
} from "./mcp/proInteractionResumeBridge.ts"
import {
  AgentQSplitRouter,
  type AgentQSplitRouterDeps
} from "./psionic/agentQSplitRouter.ts"
import {
  DesktopHostSwarmSync,
  type DesktopHostSwarmSyncOptions
} from "./psionic/desktopHostSwarmSync.ts"
import { Qwen4TelemetryHub, type Qwen4TelemetryHubDeps } from "./psionic/qwen4-telemetry-hub.ts"
import { createDesktopStore, type DesktopStore } from "./storage.ts"

const toExtendedServiceError = (service: string, err: unknown): DesktopServiceError =>
  new DesktopServiceError({
    service,
    message: err instanceof Error ? err.message : String(err)
  })

export class DesktopStoreService extends Context.Service<
  DesktopStoreService,
  DesktopStore
>()("@openagentsinc/desktop/DesktopStoreService") {}

export const makeDesktopStoreLayer = (
  dbPath?: string
): Layer.Layer<DesktopStoreService, DesktopServiceError> =>
  Layer.effect(
    DesktopStoreService,
    Effect.acquireRelease(
      Effect.try({
        try: () => createDesktopStore(dbPath),
        catch: (err) => toExtendedServiceError("DesktopStore", err)
      }),
      (store) =>
        Effect.sync(() => {
          store.close()
        })
    )
  )

export class LocalProjectsStoreService extends Context.Service<
  LocalProjectsStoreService,
  LocalProjectsStore
>()("@openagentsinc/desktop/LocalProjectsStoreService") {}

export const makeLocalProjectsStoreLayer = (
  dbPath?: string,
  opts?: LocalProjectsStoreOptions
): Layer.Layer<LocalProjectsStoreService, DesktopServiceError> =>
  Layer.effect(
    LocalProjectsStoreService,
    Effect.acquireRelease(
      Effect.try({
        try: () => createLocalProjectsStore(dbPath, opts),
        catch: (err) => toExtendedServiceError("LocalProjectsStore", err)
      }),
      (store) =>
        Effect.sync(() => {
          store.close()
        })
    )
  )

export class LocalTranscriptsStoreService extends Context.Service<
  LocalTranscriptsStoreService,
  LocalTranscriptsStore
>()("@openagentsinc/desktop/LocalTranscriptsStoreService") {}

export const makeLocalTranscriptsStoreLayer = (
  dbPath?: string,
  opts?: LocalTranscriptsStoreOptions
): Layer.Layer<LocalTranscriptsStoreService, DesktopServiceError> =>
  Layer.effect(
    LocalTranscriptsStoreService,
    Effect.acquireRelease(
      Effect.try({
        try: () => createLocalTranscriptsStore(dbPath, opts),
        catch: (err) => toExtendedServiceError("LocalTranscriptsStore", err)
      }),
      (store) =>
        Effect.sync(() => {
          store.close()
        })
    )
  )

export class ComputerUseGateService extends Context.Service<
  ComputerUseGateService,
  OutOfProcessComputerUseHelper
>()("@openagentsinc/desktop/ComputerUseGateService") {}

export const makeComputerUseGateLayer = (options?: {
  readonly consent?: NativeComputerUseConsentRegistry | undefined
  readonly probeBinPath?: string | undefined
}): Layer.Layer<ComputerUseGateService, DesktopServiceError> =>
  Layer.effect(
    ComputerUseGateService,
    Effect.acquireRelease(
      Effect.try({
        try: () => new OutOfProcessComputerUseHelper(options),
        catch: (err) => toExtendedServiceError("ComputerUseGate", err)
      }),
      (helper) =>
        Effect.sync(() => {
          helper.dispose()
        })
    )
  )

export class DesktopMcpAppRegistryService extends Context.Service<
  DesktopMcpAppRegistryService,
  DesktopMcpAppRegistry
>()("@openagentsinc/desktop/DesktopMcpAppRegistryService") {}

export const makeDesktopMcpAppRegistryLayer = (
  existing?: DesktopMcpAppRegistry
): Layer.Layer<DesktopMcpAppRegistryService> =>
  Layer.effect(
    DesktopMcpAppRegistryService,
    Effect.sync(() => existing ?? new DesktopMcpAppRegistry())
  )

export class ProInteractionResumeBridgeService extends Context.Service<
  ProInteractionResumeBridgeService,
  ProInteractionResumeBridge
>()("@openagentsinc/desktop/ProInteractionResumeBridgeService") {}

export const makeProInteractionResumeBridgeLayer = (
  deps: ProResumeBridgeDeps
): Layer.Layer<ProInteractionResumeBridgeService> =>
  Layer.effect(
    ProInteractionResumeBridgeService,
    Effect.sync(() => new ProInteractionResumeBridge(deps))
  )

export class AgentQSplitRouterService extends Context.Service<
  AgentQSplitRouterService,
  AgentQSplitRouter
>()("@openagentsinc/desktop/AgentQSplitRouterService") {}

export const makeAgentQSplitRouterLayer = (
  deps: AgentQSplitRouterDeps
): Layer.Layer<AgentQSplitRouterService> =>
  Layer.effect(
    AgentQSplitRouterService,
    Effect.acquireRelease(
      Effect.sync(() => new AgentQSplitRouter(deps)),
      (router) =>
        Effect.sync(() => {
          router.dispose()
        })
    )
  )

export class DesktopHostSwarmSyncService extends Context.Service<
  DesktopHostSwarmSyncService,
  DesktopHostSwarmSync
>()("@openagentsinc/desktop/DesktopHostSwarmSyncService") {}

export const makeDesktopHostSwarmSyncLayer = (
  options: DesktopHostSwarmSyncOptions
): Layer.Layer<DesktopHostSwarmSyncService> =>
  Layer.effect(
    DesktopHostSwarmSyncService,
    Effect.acquireRelease(
      Effect.sync(() => new DesktopHostSwarmSync(options)),
      (sync) =>
        Effect.sync(() => {
          sync.dispose()
        })
    )
  )

export class Qwen4TelemetryHubService extends Context.Service<
  Qwen4TelemetryHubService,
  Qwen4TelemetryHub
>()("@openagentsinc/desktop/Qwen4TelemetryHubService") {}

export const makeQwen4TelemetryHubLayer = (
  deps: Qwen4TelemetryHubDeps
): Layer.Layer<Qwen4TelemetryHubService> =>
  Layer.effect(
    Qwen4TelemetryHubService,
    Effect.sync(() => new Qwen4TelemetryHub(deps))
  )

export class GamebuilderBridgeService extends Context.Service<
  GamebuilderBridgeService,
  GameBuilderDesktopBridge
>()("@openagentsinc/desktop/GamebuilderBridgeService") {}

export const makeGamebuilderBridgeLayer = (
  deps?: GameBuilderDesktopBridgeDeps
): Layer.Layer<GamebuilderBridgeService, DesktopServiceError> =>
  Layer.effect(
    GamebuilderBridgeService,
    Effect.try({
      try: () => createGameBuilderDesktopBridge(deps),
      catch: (err) => toExtendedServiceError("GamebuilderBridge", err)
    })
  )
