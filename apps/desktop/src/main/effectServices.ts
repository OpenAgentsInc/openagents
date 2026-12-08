// Firm reason: 6 (Scoped Effect v4 Context.Service & Layer.effect bindings for Electron main managers #14507).
import { Context, Effect, Layer } from "effect"
import { NodePersistenceLayer } from "@openagentsinc/shared/node/effect-filesystem.ts"
import type { Duplex } from "node:stream"
import { DesktopArtifactStore, OffThreadArtifactRewriter } from "./artifacts/artifactProtocol.ts"
import { DesktopAuthManager, type DesktopAuthManagerOptions } from "./auth.ts"
import { DesktopDictationController } from "./dictation.ts"
import { DesktopServiceError } from "./effectErrors.ts"
import {
  DesktopLocalKeyManager,
  type DesktopLocalKeyManagerOptions
} from "./localEncryptionKeyManager.ts"
import {
  DesktopLogger,
  DesktopLoggerService,
  makeDesktopEffectLogger,
  makeDesktopLoggerLayer
} from "./logging.ts"
import {
  DesktopMcpAndReviewStore,
  type McpSecretCipher
} from "./mcp/desktopMcpStore.ts"
import {
  SqliteEncryptedOutboxStorage,
  type SqliteEncryptedOutboxStorageOptions
} from "./offlineOutbox.ts"
import type { TranscribeLocalSupervisor } from "./psionic/transcribe-local.ts"
import { CoworkVmManager } from "./vm/coworkVmManager.ts"
import { VsockGuestToolRouter } from "./vm/vsockBridge.ts"
import { DesktopWindowRegistry } from "./windows/registry.ts"

export {
  DesktopLogger,
  DesktopLoggerService,
  makeDesktopEffectLogger,
  makeDesktopLoggerLayer
}

const toServiceError = (service: string, err: unknown): DesktopServiceError =>
  new DesktopServiceError({
    service,
    message: err instanceof Error ? err.message : String(err)
  })

export class DesktopWindowRegistryService extends Context.Service<
  DesktopWindowRegistryService,
  DesktopWindowRegistry
>()("@openagentsinc/desktop/DesktopWindowRegistryService") {}

export const makeDesktopWindowRegistryLayer = (
  existing?: DesktopWindowRegistry
): Layer.Layer<DesktopWindowRegistryService> =>
  Layer.effect(
    DesktopWindowRegistryService,
    Effect.acquireRelease(
      Effect.sync(() => existing ?? new DesktopWindowRegistry()),
      () => Effect.logDebug("DesktopWindowRegistryService released")
    )
  )

export class DesktopLocalKeyManagerService extends Context.Service<
  DesktopLocalKeyManagerService,
  DesktopLocalKeyManager
>()("@openagentsinc/desktop/DesktopLocalKeyManagerService") {}

export const makeDesktopLocalKeyManagerLayer = (
  options?: DesktopLocalKeyManagerOptions
): Layer.Layer<DesktopLocalKeyManagerService, DesktopServiceError> =>
  Layer.effect(
    DesktopLocalKeyManagerService,
    Effect.acquireRelease(
      Effect.try({
        try: () => new DesktopLocalKeyManager(options),
        catch: (err) => toServiceError("DesktopLocalKeyManager", err)
      }),
      (manager) =>
        Effect.sync(() => {
          manager.dispose()
        })
    )
  )

export class DesktopAuthManagerService extends Context.Service<
  DesktopAuthManagerService,
  DesktopAuthManager
>()("@openagentsinc/desktop/DesktopAuthManagerService") {}

export const makeDesktopAuthManagerLayer = (
  options?: string | DesktopAuthManagerOptions
): Layer.Layer<DesktopAuthManagerService, DesktopServiceError> =>
  Layer.effect(
    DesktopAuthManagerService,
    Effect.acquireRelease(
      Effect.try({
        try: () => new DesktopAuthManager(options),
        catch: (err) => toServiceError("DesktopAuthManager", err)
      }),
      (manager) =>
        Effect.sync(() => {
          manager.dispose()
        })
    )
  )

export class DesktopMcpStoreService extends Context.Service<
  DesktopMcpStoreService,
  DesktopMcpAndReviewStore
>()("@openagentsinc/desktop/DesktopMcpStoreService") {}

export interface DesktopMcpStoreLayerOptions {
  readonly dbPath?: string | undefined
  readonly homeDir?: string | undefined
  readonly cipher?: McpSecretCipher | undefined
  readonly localKey?: Uint8Array | undefined
}

export const makeDesktopMcpStoreLayer = (
  options?: DesktopMcpStoreLayerOptions
): Layer.Layer<DesktopMcpStoreService, DesktopServiceError> =>
  Layer.effect(
    DesktopMcpStoreService,
    Effect.acquireRelease(
      DesktopMcpAndReviewStore.createEffect(options).pipe(
        Effect.provide(NodePersistenceLayer),
        Effect.mapError((err) => toServiceError("DesktopMcpAndReviewStore", err))
      ),
      (store) =>
        Effect.sync(() => {
          store.close()
        })
    )
  )

export class CoworkVmManagerService extends Context.Service<
  CoworkVmManagerService,
  CoworkVmManager
>()("@openagentsinc/desktop/CoworkVmManagerService") {}

export const makeCoworkVmManagerLayer = (
  options?: { readonly vmRootDir?: string | undefined }
): Layer.Layer<CoworkVmManagerService> =>
  Layer.effect(
    CoworkVmManagerService,
    Effect.acquireRelease(
      Effect.sync(() => new CoworkVmManager(options)),
      (manager) =>
        Effect.tryPromise({
          try: () => manager.disposeAll(),
          catch: (err) => toServiceError("CoworkVmManager", err)
        }).pipe(
          Effect.catch((err) =>
            Effect.logWarning("CoworkVmManagerService.disposeAll failed during teardown", {
              reason: err.message
            })
          )
        )
    )
  )

export class VsockGuestToolRouterService extends Context.Service<
  VsockGuestToolRouterService,
  VsockGuestToolRouter
>()("@openagentsinc/desktop/VsockGuestToolRouterService") {}

export const makeVsockGuestToolRouterLayer = (options: {
  readonly stream: Duplex
  readonly hostWorkspaceRoot: string
  readonly guestMountRoot?: string | undefined
  readonly defaultTimeoutMs?: number | undefined
}): Layer.Layer<VsockGuestToolRouterService> =>
  Layer.effect(
    VsockGuestToolRouterService,
    Effect.acquireRelease(
      Effect.sync(() => new VsockGuestToolRouter(options)),
      (router) =>
        Effect.sync(() => {
          router.dispose()
        })
    )
  )

export class DesktopArtifactStoreService extends Context.Service<
  DesktopArtifactStoreService,
  DesktopArtifactStore
>()("@openagentsinc/desktop/DesktopArtifactStoreService") {}

export const makeDesktopArtifactStoreLayer = (
  rewriter?: OffThreadArtifactRewriter
): Layer.Layer<DesktopArtifactStoreService> =>
  Layer.effect(
    DesktopArtifactStoreService,
    Effect.acquireRelease(
      Effect.sync(() => new DesktopArtifactStore(rewriter)),
      (store) =>
        Effect.tryPromise({
          try: () => store.dispose(),
          catch: (err) => toServiceError("DesktopArtifactStore", err)
        }).pipe(
          Effect.catch((err) =>
            Effect.logWarning("DesktopArtifactStoreService.dispose failed during teardown", {
              reason: err.message
            })
          )
        )
    )
  )

export class DesktopDictationControllerService extends Context.Service<
  DesktopDictationControllerService,
  DesktopDictationController
>()("@openagentsinc/desktop/DesktopDictationControllerService") {}

export const makeDesktopDictationControllerLayer = (options: {
  readonly supervisor: TranscribeLocalSupervisor
  readonly configPath?: string | undefined
  readonly pushEvent?: ((event: import("./dictation.ts").DesktopDictationPushEvent) => void) | undefined
}): Layer.Layer<DesktopDictationControllerService> =>
  Layer.effect(
    DesktopDictationControllerService,
    Effect.acquireRelease(
      Effect.sync(() => new DesktopDictationController(options)),
      (controller) =>
        Effect.tryPromise({
          try: () => controller.dispose(),
          catch: (err) => toServiceError("DesktopDictationController", err)
        }).pipe(
          Effect.catch((err) =>
            Effect.logWarning("DesktopDictationControllerService.dispose failed during teardown", {
              reason: err.message
            })
          )
        )
    )
  )

export class SqliteEncryptedOutboxStorageService extends Context.Service<
  SqliteEncryptedOutboxStorageService,
  SqliteEncryptedOutboxStorage
>()("@openagentsinc/desktop/SqliteEncryptedOutboxStorageService") {}

export const makeSqliteEncryptedOutboxStorageLayer = (
  options: SqliteEncryptedOutboxStorageOptions
): Layer.Layer<SqliteEncryptedOutboxStorageService, DesktopServiceError> =>
  Layer.effect(
    SqliteEncryptedOutboxStorageService,
    Effect.acquireRelease(
      Effect.try({
        try: () => new SqliteEncryptedOutboxStorage(options),
        catch: (err) => toServiceError("SqliteEncryptedOutboxStorage", err)
      }),
      (storage) =>
        Effect.sync(() => {
          storage.close()
        })
    )
  )

export * from "./desktopExtendedServices.ts"
export * from "./wallet/desktopWalletCustody.ts"
export * from "./wallet/desktopWalletRpcServer.ts"
