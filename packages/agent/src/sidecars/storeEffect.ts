// Firm reason: 6 (Effect v4 Service, Layer, and typed error helpers for canonical PsionicModelStore #14499)

import { Context, Effect, Layer, PubSub } from "effect";
import { INKLING_2_MINI_CUSTOM, type PsionicCompanionFile } from "./catalog.ts";
import {
  ModelDiskSpaceError,
  ModelDownloadError,
  ModelManifestError,
  ModelVerificationError,
  type PsionicStoreError,
} from "./sidecarErrors.ts";
import { PsionicModelStore } from "./store.ts";
import type { DeleteVariantOptions, PsionicStoreOptions } from "./storeIo.ts";

export function classifyPsionicStoreError(
  variantId: string,
  err: unknown,
): PsionicStoreError {
  if (
    err instanceof ModelDownloadError ||
    err instanceof ModelVerificationError ||
    err instanceof ModelDiskSpaceError ||
    err instanceof ModelManifestError
  ) {
    return err;
  }
  const message = err instanceof Error ? err.message : String(err);
  if (/disk space|not enough free|ENOSPC/i.test(message)) {
    return new ModelDiskSpaceError({
      variantId,
      requiredBytes: 0,
      availableBytes: 0,
      message,
    });
  }
  if (/sha-?256|checksum|verif|gguf|corrupt/i.test(message)) {
    return new ModelVerificationError({
      variantId,
      message,
    });
  }
  if (/manifest|unknown psionic/i.test(message)) {
    return new ModelManifestError({
      variantId,
      message,
      cause: err,
    });
  }
  return new ModelDownloadError({
    variantId,
    message,
    cause: err,
  });
}

export const getVariantStatusEffect = Effect.fn("PsionicModelStore.getStatus")(
  function* (store: PsionicModelStore, variantId: string) {
    return yield* Effect.try({
      try: () => store.getStatus(variantId),
      catch: (err) => classifyPsionicStoreError(variantId, err),
    });
  },
);

export const getCompanionStatusEffect = Effect.fn("PsionicModelStore.getCompanionStatus")(
  function* (store: PsionicModelStore, companionOrId?: PsionicCompanionFile | string) {
    const id =
      typeof companionOrId === "string"
        ? companionOrId
        : (companionOrId?.id ?? store.companion.id);
    return yield* Effect.try({
      try: () =>
        store.getCompanionStatus(
          companionOrId !== undefined ? store.getCompanion(companionOrId) : undefined,
        ),
      catch: (err) => classifyPsionicStoreError(id, err),
    });
  },
);

export const downloadVariantEffect = Effect.fn("PsionicModelStore.download")(
  function* (store: PsionicModelStore, variantId: string) {
    return yield* Effect.tryPromise({
      try: () => store.download(variantId),
      catch: (err) => classifyPsionicStoreError(variantId, err),
    });
  },
);

export const downloadCompanionEffect = Effect.fn("PsionicModelStore.downloadCompanion")(
  function* (store: PsionicModelStore, companionOrId?: PsionicCompanionFile | string) {
    const id =
      typeof companionOrId === "string"
        ? companionOrId
        : (companionOrId?.id ?? store.companion.id);
    return yield* Effect.tryPromise({
      try: () => store.downloadCompanion(companionOrId),
      catch: (err) => classifyPsionicStoreError(id, err),
    });
  },
);

export const verifyVariantEffect = Effect.fn("PsionicModelStore.verifyVariant")(
  function* (store: PsionicModelStore, variantId: string) {
    return yield* Effect.tryPromise({
      try: () => store.verifyVariant(variantId),
      catch: (err) => classifyPsionicStoreError(variantId, err),
    });
  },
);

export const verifyCompanionEffect = Effect.fn("PsionicModelStore.verifyCompanion")(
  function* (store: PsionicModelStore, companionOrId?: PsionicCompanionFile | string) {
    const id =
      typeof companionOrId === "string"
        ? companionOrId
        : (companionOrId?.id ?? store.companion.id);
    return yield* Effect.tryPromise({
      try: () => store.verifyCompanion(companionOrId),
      catch: (err) => classifyPsionicStoreError(id, err),
    });
  },
);

export const importCustomModelEffect = Effect.fn("PsionicModelStore.importCustomModel")(
  function* (store: PsionicModelStore, sourcePath: string, customVariantId?: string) {
    return yield* Effect.tryPromise({
      try: () => store.importCustomModel(sourcePath, customVariantId),
      catch: (err) => classifyPsionicStoreError(customVariantId ?? INKLING_2_MINI_CUSTOM.id, err),
    });
  },
);

export const deleteVariantEffect = Effect.fn("PsionicModelStore.deleteVariant")(
  function* (store: PsionicModelStore, variantId: string, opts: DeleteVariantOptions = {}) {
    return yield* Effect.tryPromise({
      try: () => store.deleteVariant(variantId, opts),
      catch: (err) => classifyPsionicStoreError(variantId, err),
    });
  },
);

export const cancelStoreDownloadEffect = Effect.fn("PsionicModelStore.cancel")(function* (
  store: PsionicModelStore,
) {
  yield* Effect.tryPromise({
    try: () => store.cancel(),
    catch: (err) => (err instanceof Error ? err.message : String(err)),
  }).pipe(
    Effect.catch((reason) =>
      Effect.logDebug("PsionicModelStore.cancel ignored teardown error", {
        reason,
      }),
    ),
  );
});

export class PsionicModelStoreService extends Context.Service<
  PsionicModelStoreService,
  PsionicModelStore
>()("@openagentsinc/agent/PsionicModelStoreService") {}

/**
 * Builds a scoped Effect `Layer` providing the canonical `PsionicModelStoreService`.
 * Cancels any active downloads and shuts down PubSub streams when the `Scope` closes.
 */
export const makePsionicModelStoreLayer = (
  opts: PsionicStoreOptions = {},
): Layer.Layer<PsionicModelStoreService> =>
  Layer.effect(
    PsionicModelStoreService,
    Effect.acquireRelease(
      Effect.sync(() => new PsionicModelStore(opts)),
      (store) =>
        Effect.gen(function* () {
          yield* cancelStoreDownloadEffect(store);
          yield* PubSub.shutdown(store.progressPubSub);
          yield* PubSub.shutdown(store.statusPubSub);
        }),
    ),
  );
