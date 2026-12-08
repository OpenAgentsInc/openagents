/**
 * Scoped Effect v4 `Context.Service` + `Layer.effect` bindings for `@openagentsinc/gamebuilder`
 * server controllers and notification adapters (#14509).
 */
import { Context, Effect, Layer } from "effect"
import { WorldBackupService, type WorldBackupServiceOptions } from "./backups.ts"
import { CommunityGateService, type CommunityGateServiceOptions } from "./community-gate.ts"
import { GameBuilderServiceError, NotificationDeliveryError } from "./effectErrors.ts"
import type { WorldBlobStore } from "./gcs.ts"
import { LanDiscoveryService, type LanDiscoveryOptions } from "./lan-host.ts"
import {
  EmailApiLive,
  InMemoryNotificationLive,
  makeParentPermissionsLayer,
  ParentNotificationAdapterService,
  ParentPermissionsEffectService,
  SmsApiLive,
  WebhookPushLive
} from "./parent-permissions.ts"
import { ResumableTransferStore } from "./resumable-transfer.ts"
import { TwitchBridgeManager } from "./stream-bridge.ts"
import { WorldManager, type WorldManagerOptions } from "./world-manager.ts"

export class WorldManagerService extends Context.Service<
  WorldManagerService,
  WorldManager
>()("@openagentsinc/gamebuilder/WorldManagerService") {}

/**
 * Scoped Effect `Layer` providing `WorldManagerService` with guaranteed
 * `drainAll()` cleanup (flushing worlds and interrupting all `FiberMap` loops)
 * on `Scope` close (#14509).
 */
export const makeWorldManagerLayer = (
  options: WorldManagerOptions
): Layer.Layer<WorldManagerService> =>
  Layer.effect(
    WorldManagerService,
    Effect.acquireRelease(
      Effect.sync(() => new WorldManager(options)),
      (manager) =>
        Effect.tryPromise({
          try: () => manager.drainAll(),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(Effect.catch(() => Effect.void))
    )
  )

export {
  EmailApiLive,
  GameBuilderServiceError,
  InMemoryNotificationLive,
  makeParentPermissionsLayer,
  NotificationDeliveryError,
  ParentNotificationAdapterService,
  ParentPermissionsEffectService,
  SmsApiLive,
  WebhookPushLive
}

export class LanDiscoveryEffectService extends Context.Service<
  LanDiscoveryEffectService,
  LanDiscoveryService
>()("@openagentsinc/gamebuilder/LanDiscoveryEffectService") {}

export const makeLanDiscoveryLayer = (
  options?: LanDiscoveryOptions
): Layer.Layer<LanDiscoveryEffectService> =>
  Layer.effect(
    LanDiscoveryEffectService,
    Effect.acquireRelease(
      Effect.sync(() => new LanDiscoveryService(options)),
      (discovery) =>
        Effect.tryPromise({
          try: () => discovery.stop({ sendBye: true }),
          catch: (err) => (err instanceof Error ? err.message : String(err))
        }).pipe(Effect.catch(() => Effect.void))
    )
  )

export class CommunityGateEffectService extends Context.Service<
  CommunityGateEffectService,
  CommunityGateService
>()("@openagentsinc/gamebuilder/CommunityGateEffectService") {}

export const makeCommunityGateLayer = (
  options: CommunityGateServiceOptions
): Layer.Layer<CommunityGateEffectService> =>
  Layer.succeed(CommunityGateEffectService, new CommunityGateService(options))

export class ResumableTransferStoreService extends Context.Service<
  ResumableTransferStoreService,
  ResumableTransferStore
>()("@openagentsinc/gamebuilder/ResumableTransferStoreService") {}

export const makeResumableTransferStoreLayer = (
  blobs: WorldBlobStore
): Layer.Layer<ResumableTransferStoreService> =>
  Layer.succeed(ResumableTransferStoreService, new ResumableTransferStore(blobs))

export class WorldBackupEffectService extends Context.Service<
  WorldBackupEffectService,
  WorldBackupService
>()("@openagentsinc/gamebuilder/WorldBackupEffectService") {}

export const makeWorldBackupLayer = (
  options: WorldBackupServiceOptions
): Layer.Layer<WorldBackupEffectService> =>
  Layer.succeed(WorldBackupEffectService, new WorldBackupService(options))

export class TwitchBridgeManagerService extends Context.Service<
  TwitchBridgeManagerService,
  TwitchBridgeManager
>()("@openagentsinc/gamebuilder/TwitchBridgeManagerService") {}

export const makeTwitchBridgeManagerLayer = (): Layer.Layer<TwitchBridgeManagerService> =>
  Layer.effect(
    TwitchBridgeManagerService,
    Effect.acquireRelease(
      Effect.sync(() => new TwitchBridgeManager()),
      (bridge) =>
        Effect.sync(() => {
          bridge.disconnectAll()
        })
    )
  )
