import {
  canonicalEncryptedEnvelopeDigest,
  canonicalSyncDigest,
  type CanonicalSyncDigestInput,
} from "@openagentsinc/shared/sync-digest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { DatabaseReader, DatabaseWriter } from "../_generated/services";
import type { E2eeBundleTargetKind, EncryptionTier } from "./schemas";

export const isDeviceRevokedDoc = (doc: {
  readonly status?: string | undefined;
  readonly revokedAtMs?: number | undefined;
}): boolean => doc.status === "revoked" || doc.revokedAtMs !== undefined;

export const inferBundleTargetKind = (
  targetId: string,
): E2eeBundleTargetKind => {
  if (targetId.startsWith("prf:")) return "passkey_prf";
  if (targetId === "recovery_kit" || targetId.startsWith("recovery:")) {
    return "recovery_kit";
  }
  return "device";
};

export type E2eeSyncPrecheckOutcome =
  | { readonly kind: "ok" }
  | {
      readonly kind: "device_revoked";
      readonly deviceId: string;
    }
  | {
      readonly kind: "epoch_stale";
      readonly providedEpoch: number;
      readonly minWriteEpoch: number;
      readonly currentEpoch: number;
    }
  | {
      readonly kind: "replayed_op_seq";
      readonly deviceId: string;
      readonly deviceOpSeq: number;
      readonly lastCommittedDeviceOpSeq: number;
    };

/**
 * Enforces E2EE sync relay invariants in a single Convex transaction:
 *   1. Permanently revoked devices (`status === "revoked"` or `revokedAtMs` set) -> `DEVICE_REVOKED`
 *   2. Monotonic `deviceOpSeq <= devices.lastCommittedDeviceOpSeq` -> idempotent `replayed: true`
 *      even after >30-day `syncOperations` retention pruning
 *   3. Stale `keyEpoch < accountKeyEpochs.minWriteEpoch` -> `EPOCH_STALE` (409)
 */
export const checkE2eeSyncPreconditionsInTx = (input: {
  readonly accountId: string;
  readonly deviceId?: string | undefined;
  readonly deviceOpSeq?: number | undefined;
  readonly keyEpoch?: number | undefined;
  readonly encryptionTier?: EncryptionTier | undefined;
  readonly hasCiphertextEnvelope: boolean;
}): Effect.Effect<E2eeSyncPrecheckOutcome, never, DatabaseReader> =>
  Effect.gen(function* () {
    const reader = yield* DatabaseReader;
    const cleanDeviceId = input.deviceId?.trim() ?? "";

    if (cleanDeviceId.length > 0) {
      const devOpt = yield* reader
        .table("devices")
        .index("by_account_device", (q) =>
          q.eq("accountId", input.accountId).eq("deviceId", cleanDeviceId),
        )
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(devOpt)) {
        if (isDeviceRevokedDoc(devOpt.value)) {
          return {
            kind: "device_revoked" as const,
            deviceId: cleanDeviceId,
          };
        }
        const lastSeq = devOpt.value.lastCommittedDeviceOpSeq;
        if (
          input.deviceOpSeq !== undefined &&
          Number.isInteger(input.deviceOpSeq) &&
          input.deviceOpSeq > 0 &&
          lastSeq !== undefined &&
          input.deviceOpSeq <= lastSeq
        ) {
          return {
            kind: "replayed_op_seq" as const,
            deviceId: cleanDeviceId,
            deviceOpSeq: input.deviceOpSeq,
            lastCommittedDeviceOpSeq: lastSeq,
          };
        }
      }
    }

    const shouldCheckEpoch =
      input.keyEpoch !== undefined ||
      input.encryptionTier === "e2ee_pq" ||
      input.hasCiphertextEnvelope;

    if (shouldCheckEpoch) {
      const latestEpochOpt = yield* reader
        .table("accountKeyEpochs")
        .index("by_account_epoch", (q) => q.eq("accountId", input.accountId), "desc")
        .first()
        .pipe(Effect.orDie);

      if (Option.isSome(latestEpochOpt)) {
        const providedEpoch = input.keyEpoch ?? 0;
        if (providedEpoch < latestEpochOpt.value.minWriteEpoch) {
          return {
            kind: "epoch_stale" as const,
            providedEpoch,
            minWriteEpoch: latestEpochOpt.value.minWriteEpoch,
            currentEpoch: latestEpochOpt.value.epoch,
          };
        }
      }
    }

    return { kind: "ok" as const };
  });

/**
 * Permanently advances `devices.lastCommittedDeviceOpSeq` after a sync mutation commits.
 * Never resurrects a revoked device tombstone.
 */
export const recordCommittedDeviceOpSeqInTx = (input: {
  readonly accountId: string;
  readonly deviceId?: string | undefined;
  readonly deviceOpSeq?: number | undefined;
  readonly nowMs: number;
}): Effect.Effect<void, never, DatabaseReader | DatabaseWriter> =>
  Effect.gen(function* () {
    const cleanDeviceId = input.deviceId?.trim() ?? "";
    if (
      cleanDeviceId.length === 0 ||
      input.deviceOpSeq === undefined ||
      !Number.isInteger(input.deviceOpSeq) ||
      input.deviceOpSeq <= 0
    ) {
      return;
    }
    const reader = yield* DatabaseReader;
    const writer = yield* DatabaseWriter;
    const devOpt = yield* reader
      .table("devices")
      .index("by_account_device", (q) =>
        q.eq("accountId", input.accountId).eq("deviceId", cleanDeviceId),
      )
      .first()
      .pipe(Effect.orDie);

    if (Option.isSome(devOpt)) {
      if (isDeviceRevokedDoc(devOpt.value)) return;
      const prev = devOpt.value.lastCommittedDeviceOpSeq ?? 0;
      if (input.deviceOpSeq > prev) {
        yield* writer
          .table("devices")
          .patch(devOpt.value._id, {
            lastCommittedDeviceOpSeq: input.deviceOpSeq,
            lastSyncMs: input.nowMs,
          })
          .pipe(Effect.orDie);
      }
    }
  });

export const computeSyncOperationDigest = (
  args: CanonicalSyncDigestInput & {
    readonly keyEpoch?: number | undefined;
    readonly ciphertextEnvelope?: string | undefined;
    readonly deviceId?: string | undefined;
    readonly deviceOpSeq?: number | undefined;
  },
): string => {
  if (
    args.ciphertextEnvelope !== undefined &&
    args.ciphertextEnvelope.length > 0
  ) {
    return canonicalEncryptedEnvelopeDigest({
      operation: args.operation,
      conversation: args.conversation,
      turn: args.turn,
      keyEpoch: args.keyEpoch ?? 1,
      ciphertextEnvelope: args.ciphertextEnvelope,
      compute: args.compute,
      deviceId: args.deviceId,
      deviceOpSeq: args.deviceOpSeq,
    });
  }
  return canonicalSyncDigest(args);
};
