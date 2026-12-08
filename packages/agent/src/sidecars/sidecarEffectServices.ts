// Firm reason: 6 (Scoped Effect v4 Context.Service + Layer.effect bindings for remaining sidecar controllers and stores #14517).
import { Context, Effect, Layer } from "effect"
import {
  ChatTemplateOverrideIndex,
  type ChatTemplateOverrideIndexOptions
} from "./chatTemplateOverrides.ts"
import {
  createLocalModelController,
  type LocalModelController,
  type LocalModelControllerDeps,
  type LocalModelPrefsSlice
} from "./localModelController.ts"
import { ModelProfileStore, type ModelProfileStoreOptions } from "./modelProfileStore.ts"
import {
  LocalSidecarRouter,
  OlmicroShadowSidecarCoordinator
} from "./olmicroLayer2Sidecars.ts"
import { SwarmTransferSupervisor } from "./swarmOperations.ts"
import { SwarmSeedManager, type SwarmSeedManagerOptions } from "./swarmSeedManager.ts"

export class OlmicroShadowSidecarService extends Context.Service<
  OlmicroShadowSidecarService,
  OlmicroShadowSidecarCoordinator
>()("@openagentsinc/agent/OlmicroShadowSidecarService") {}

export const makeOlmicroShadowSidecarLayer = (
  options?: ConstructorParameters<typeof OlmicroShadowSidecarCoordinator>[0]
): Layer.Layer<OlmicroShadowSidecarService> =>
  Layer.effect(
    OlmicroShadowSidecarService,
    Effect.acquireRelease(
      Effect.sync(() => new OlmicroShadowSidecarCoordinator(options)),
      (coordinator) =>
        Effect.sync(() => {
          coordinator.close()
        })
    )
  )

export class LocalSidecarRouterService extends Context.Service<
  LocalSidecarRouterService,
  LocalSidecarRouter
>()("@openagentsinc/agent/LocalSidecarRouterService") {}

export const makeLocalSidecarRouterLayer = (
  options?: ConstructorParameters<typeof LocalSidecarRouter>[0]
): Layer.Layer<LocalSidecarRouterService> =>
  Layer.succeed(LocalSidecarRouterService, new LocalSidecarRouter(options))

export class SwarmTransferSupervisorService extends Context.Service<
  SwarmTransferSupervisorService,
  SwarmTransferSupervisor
>()("@openagentsinc/agent/SwarmTransferSupervisorService") {}

export const makeSwarmTransferSupervisorLayer = (
  options: ConstructorParameters<typeof SwarmTransferSupervisor>[0]
): Layer.Layer<SwarmTransferSupervisorService> =>
  Layer.effect(
    SwarmTransferSupervisorService,
    Effect.acquireRelease(
      Effect.sync(() => new SwarmTransferSupervisor(options)),
      (supervisor) =>
        Effect.sync(() => {
          supervisor.pauseAll()
        })
    )
  )

export class ChatTemplateOverrideIndexService extends Context.Service<
  ChatTemplateOverrideIndexService,
  ChatTemplateOverrideIndex
>()("@openagentsinc/agent/ChatTemplateOverrideIndexService") {}

export const makeChatTemplateOverrideIndexLayer = (
  options?: ChatTemplateOverrideIndexOptions
): Layer.Layer<ChatTemplateOverrideIndexService> =>
  Layer.succeed(ChatTemplateOverrideIndexService, new ChatTemplateOverrideIndex(options))

export class ModelProfileStoreService extends Context.Service<
  ModelProfileStoreService,
  ModelProfileStore
>()("@openagentsinc/agent/ModelProfileStoreService") {}

export const makeModelProfileStoreLayer = (
  options?: ModelProfileStoreOptions
): Layer.Layer<ModelProfileStoreService> =>
  Layer.succeed(ModelProfileStoreService, new ModelProfileStore(options))

export class SwarmSeedManagerService extends Context.Service<
  SwarmSeedManagerService,
  SwarmSeedManager
>()("@openagentsinc/agent/SwarmSeedManagerService") {}

export const makeSwarmSeedManagerLayer = (
  options: SwarmSeedManagerOptions
): Layer.Layer<SwarmSeedManagerService> =>
  Layer.effect(
    SwarmSeedManagerService,
    Effect.acquireRelease(
      Effect.sync(() => new SwarmSeedManager(options)),
      (manager) =>
        Effect.tryPromise({
          try: () => manager.stop(),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(Effect.catch(() => Effect.void))
    )
  )

export class LocalModelControllerService extends Context.Service<
  LocalModelControllerService,
  LocalModelController
>()("@openagentsinc/agent/LocalModelControllerService") {}

export const makeLocalModelControllerLayer = (
  deps: LocalModelControllerDeps<LocalModelPrefsSlice>
): Layer.Layer<LocalModelControllerService> =>
  Layer.effect(
    LocalModelControllerService,
    Effect.acquireRelease(
      Effect.sync(() => createLocalModelController(deps)),
      (controller) =>
        Effect.tryPromise({
          try: () => controller.dispose(),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(Effect.catch(() => Effect.void))
    )
  )
